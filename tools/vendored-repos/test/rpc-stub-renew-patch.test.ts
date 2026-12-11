import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Record from "effect/Record";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";

import { ambiguity, ambiguousAnchors } from "./support/ambiguousAnchors.ts";

const review =
  "The vendored Alchemy RPC stub no longer renews, retries or is built the way " +
  "patches/@alchemy.run__cloudflare@<version>.patch was reviewed against. Read `makeRpcStub` in " +
  "repos/alchemy/packages/cloudflare/src/Workers/Rpc.ts, the `renew` callers in DurableObject.ts and ObjectHost.ts " +
  "beside it, and `unwrapDefects` in repos/alchemy/packages/alchemy/src/Workers/ObjectHost.ts. If upstream now takes " +
  "a new stub after any failed call, or `unwrapDefects` takes a new stub per try, delete the patch and its " +
  "`patchedDependencies` entry, then run `apps/infra/test/local/redelivery.test.ts` five times, one at a time: " +
  "retire it only when the aggregate-outbox case passes all five. Otherwise re-derive the one-line hunk " +
  "(docs/guides/rpc-stub-patch.md).";

// The upstream lines the patch is written against, by file under `repos/alchemy/packages`.
const anchors: globalThis.Record<string, ReadonlyArray<string>> = {
  // The condition the hunk replaces, and the placeholder retry it leaves alone.
  "cloudflare/src/Workers/Rpc.ts": [
    "                  if (options?.renew !== undefined && isPlaceholderReset(error.cause))",
    "                while: (error) => isPlaceholderReset(error.cause),",
  ],
  // The stubs that pass `renew`: each renews the same name or id in the same, already placed, namespace.
  "cloudflare/src/Workers/DurableObject.ts": [
    "              renew: () => ns!.getByName(name, options),",
    "              renew: () => ns!.get(id, options),",
  ],
  "cloudflare/src/Workers/ObjectHost.ts": ["        renew: () => namespace.getByName(name, options),"],
  // Domain's calls between objects retry the same stub's call, so the renewed stub is what the retries reach.
  "alchemy/src/Workers/ObjectHost.ts": ["    Effect.retry(TRANSIT_RETRY),"],
};

const packages = Effect.gen(function* () {
  const path = yield* Path.Path;

  return yield* path.fromFileUrl(new URL("../../../repos/alchemy/packages/", import.meta.url));
});

const readVendored = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* packages;

  return yield* fs.readFileString(path.join(root, file));
});

/** Returns, by file, the anchors missing from vendored source and every anchor appearing more than once. */
const gaps = (files: globalThis.Record<string, string>) => ({
  missing: Function.pipe(
    anchors,
    Record.map((lines, file) => {
      const source = Option.getOrElse(Record.get(files, file), () => "");

      return Array.filter(lines, (line) => !String.includes(source, line));
    }),
    Record.filter(Array.isReadonlyArrayNonEmpty),
  ),
  ambiguous: Array.flatMap(Record.toEntries(anchors), ([file, lines]) =>
    ambiguousAnchors(
      Option.getOrElse(Record.get(files, file), () => ""),
      lines,
    ),
  ),
});

const vendoredFiles = Effect.forEach(
  Record.keys(anchors),
  (file) => readVendored(file).pipe(Effect.map((text) => [file, text] as const)),
  { concurrency: 1 },
).pipe(Effect.map(Record.fromEntries));

it.layer(NodeServices.layer)((withFiles) => {
  withFiles.effect("patches the version the vendored source holds", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* path.fromFileUrl(new URL("../../../", import.meta.url));
      const workspace = yield* fs.readFileString(path.join(root, "pnpm-workspace.yaml"));
      const manifest = yield* readVendored("cloudflare/package.json");

      const maybePatched = Function.pipe(
        workspace,
        String.match(/"@alchemy\.run\/cloudflare@([^"]+)": patches\//u),
        Option.map(([, version]) => version),
      );

      const maybeHeld = Function.pipe(
        manifest,
        String.match(/"version": "([^"]+)"/u),
        Option.map(([, version]) => version),
      );

      expect(Option.isSome(maybePatched)).toBe(true);
      expect(maybePatched).toStrictEqual(maybeHeld);
    }),
  );

  withFiles.effect(
    "is still needed and applies as reviewed: a stub renews only after a placeholder reset, and retries reuse it",
    () =>
      Effect.gen(function* () {
        const files = yield* vendoredFiles;
        const found = gaps(files);

        expect(found.ambiguous, ambiguity).toStrictEqual([]);
        expect(found.missing, review).toStrictEqual({});
      }),
  );

  withFiles.effect("fails on a copy of the stub that renews after any failed call", () =>
    Effect.gen(function* () {
      const files = yield* vendoredFiles;

      const renewed = yield* Record.modify(
        files,
        "cloudflare/src/Workers/Rpc.ts",
        String.replace(
          "if (options?.renew !== undefined && isPlaceholderReset(error.cause))",
          "if (options?.renew !== undefined)",
        ),
      ).pipe(Effect.fromOption);

      expect(gaps(renewed).missing).toStrictEqual({
        "cloudflare/src/Workers/Rpc.ts": [
          "                  if (options?.renew !== undefined && isPlaceholderReset(error.cause))",
        ],
      });
    }),
  );
});
