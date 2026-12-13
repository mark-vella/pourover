import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";

import { ambiguity, ambiguousAnchors } from "./support/ambiguousAnchors.ts";

const reapply =
  "The vendored Alchemy workerd launcher no longer classifies a failed start the way " +
  "patches/@alchemy.run__cloudflare-runtime@<version>.patch was written against: either `classifyWorkerdError` no " +
  "longer takes the first `service <name>:` line of stderr as a config error, or `serve` no longer retries a start " +
  "only on a SystemError. Read both in repos/alchemy/packages/cloudflare-runtime/src/core/workerd/Workerd.ts and " +
  "re-derive the one-line hunk (docs/guides/workerd-start-patch.md), or delete the patch if a start that dies after a " +
  "compatibility notice is now retried.";

const retire =
  "The vendored Alchemy workerd launcher now handles, or no longer causes, workerd's notice that a compatibility flag " +
  "became the default: `classifyWorkerdError` mentions it, or Alchemy stops adding `new_module_registry` on its own, " +
  "or its default compatibility date moved before 2026-11-17. The patch may be retired. Delete " +
  "patches/@alchemy.run__cloudflare-runtime@<version>.patch and its `patchedDependencies` entry, then run " +
  "`apps/infra/test/local/domain-erasure.test.ts` and `domain-jurisdiction.test.ts` five times each, one at a time; " +
  "retire it only when all ten pass (docs/guides/workerd-start-patch.md).";

const replacedByTheHunk = ["const serviceLine = lines.find((line) => /^service [^:]+:/.test(line));"];

const retriesOnlyASystemError = ['        while: (error) => error._tag === "SystemError",'];

const addsTheFlag = ['      defaults.add("new_module_registry");'];

const defaultDate = /export const DEFAULT_COMPATIBILITY_DATE = "(\d{4}-\d{2}-\d{2})";/u;

const vendored = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* path.fromFileUrl(new URL("../../../", import.meta.url));

  return yield* fs.readFileString(path.join(root, file));
});

const runtime = "repos/alchemy/packages/cloudflare-runtime";

it.layer(NodeServices.layer)((withFiles) => {
  withFiles.effect("patches the version the vendored source holds", () =>
    Effect.gen(function* () {
      const workspace = yield* vendored("pnpm-workspace.yaml");
      const manifest = yield* vendored(`${runtime}/package.json`);

      const maybePatched = Function.pipe(
        workspace,
        String.match(/"@alchemy\.run\/cloudflare-runtime@([^"]+)": patches\//u),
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
    "is still applicable: the classifier takes the first `service` line, and only a SystemError retries",
    () =>
      Effect.gen(function* () {
        const workerd = yield* vendored(`${runtime}/src/core/workerd/Workerd.ts`);
        const anchors = [...replacedByTheHunk, ...retriesOnlyASystemError];

        expect(ambiguousAnchors(workerd, anchors), ambiguity).toStrictEqual([]);
        expect(
          Array.filter(anchors, (anchor) => !String.includes(workerd, anchor)),
          reapply,
        ).toStrictEqual([]);
      }),
  );

  withFiles.effect(
    "is still needed: Alchemy adds the flag at a date where workerd notes it, and reads the note as fatal",
    () =>
      Effect.gen(function* () {
        const workerd = yield* vendored(`${runtime}/src/core/workerd/Workerd.ts`);
        const constants = yield* vendored(`${runtime}/src/core/internal/constants.ts`);

        const maybeDate = Function.pipe(
          constants,
          String.match(defaultDate),
          Option.map(([, found]) => found),
        );

        expect(
          {
            handlesTheNotice: String.includes(workerd, "became the default"),
            addsTheFlag: Array.every(addsTheFlag, (line) => String.includes(constants, line)),
            noticedAtTheDefaultDate: Option.exists(maybeDate, (found) => found !== undefined && found >= "2026-11-17"),
          },
          retire,
        ).toStrictEqual({ handlesTheNotice: false, addsTheFlag: true, noticedAtTheDefaultDate: true });
      }),
  );
});
