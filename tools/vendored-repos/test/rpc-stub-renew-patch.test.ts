import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Record from "effect/Record";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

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

/** By file, the anchors the vendored source no longer holds, and every anchor it holds more than once. */
const gaps = (files: globalThis.Record<string, string>) => ({
  missing: Record.filter(
    Record.map(anchors, (lines, file) =>
      Array.filter(lines, (line) => !String.includes(line)(Option.getOrElse(Record.get(files, file), () => ""))),
    ),
    Array.isReadonlyArrayNonEmpty,
  ),
  ambiguous: Array.flatMap(Record.toEntries(anchors), ([file, lines]) =>
    ambiguousAnchors(
      Option.getOrElse(Record.get(files, file), () => ""),
      lines,
    ),
  ),
});

const vendoredFiles = Effect.gen(function* () {
  const entries = yield* Effect.forEach(
    Record.keys(anchors),
    (file) => Effect.map(readVendored(file), (text) => [file, text] as const),
    { concurrency: 1 },
  );

  return Record.fromEntries(entries);
});

describe("@alchemy.run/cloudflare RPC stub renew patch", () => {
  it.layer(NodeServices.layer)((withFiles) => {
    withFiles.effect("patches the version the vendored source holds", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* path.fromFileUrl(new URL("../../../", import.meta.url));
        const workspace = yield* fs.readFileString(path.join(root, "pnpm-workspace.yaml"));
        const manifest = yield* readVendored("cloudflare/package.json");

        const patched = Option.map(
          String.match(/"@alchemy\.run\/cloudflare@([^"]+)": patches\//u)(workspace),
          ([, version]) => version,
        );

        const held = Option.map(String.match(/"version": "([^"]+)"/u)(manifest), ([, version]) => version);

        expect(Option.isSome(patched)).toBe(true);
        expect(patched).toStrictEqual(held);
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

        const renewed = yield* Effect.fromOption(
          Record.modify(
            files,
            "cloudflare/src/Workers/Rpc.ts",
            String.replace(
              "if (options?.renew !== undefined && isPlaceholderReset(error.cause))",
              "if (options?.renew !== undefined)",
            ),
          ),
        );

        expect(gaps(renewed).missing).toStrictEqual({
          "cloudflare/src/Workers/Rpc.ts": [
            "                  if (options?.renew !== undefined && isPlaceholderReset(error.cause))",
          ],
        });
      }),
    );
  });
});
