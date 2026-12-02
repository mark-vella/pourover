import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { ambiguity, ambiguousAnchors } from "./support/ambiguousAnchors.ts";

const review =
  "Either the vendored Alchemy Drizzle provider no longer hands `drizzle-kit up` the absolute folder it upgrades, or " +
  "the vendored drizzle-kit no longer reads each snapshot at `./${path}`. Read `upgradeFolder` in " +
  "repos/alchemy/packages/drizzle/src/Schema.ts and `validateWithReport` in " +
  "repos/drizzle-orm/drizzle-kit/src/utils/utils-node.ts. If Alchemy now passes a cwd-relative folder, or drizzle-kit " +
  "reads the path as given, delete patches/@alchemy.run__drizzle@2.0.0-beta.87.patch and its `patchedDependencies` " +
  "entry, then run `pnpm --filter @pourover/infra run plan --stage prod` with `MAIL_FROM` set: the plan must compute, " +
  "not fail with `DrizzleKitFailed` and an ENOENT on `.//tmp/alchemy-drizzle-…`. Otherwise re-derive the hunk from " +
  "the new `upgradeFolder` (docs/guides/database.md section 6).";

const replacedByTheHunk = ["const { upgraded } = yield* drizzleKit.up({ dialect: cliDialect(props), out });"];

const readsSnapshotsUnderCwd = ["const raw = JSON.parse(readFileSync(`./${it}`).toString());"];

describe("@alchemy.run/drizzle up path patch", () => {
  it.layer(NodeServices.layer)((withFiles) => {
    withFiles.effect(
      "is still needed: Alchemy upgrades an absolute folder, and drizzle-kit reads each snapshot under the cwd",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* path.fromFileUrl(new URL("../../../repos/", import.meta.url));

          const provider = yield* fs.readFileString(path.join(root, "alchemy/packages/drizzle/src/Schema.ts"));
          const kit = yield* fs.readFileString(path.join(root, "drizzle-orm/drizzle-kit/src/utils/utils-node.ts"));

          expect(
            [...ambiguousAnchors(provider, replacedByTheHunk), ...ambiguousAnchors(kit, readsSnapshotsUnderCwd)],
            ambiguity,
          ).toStrictEqual([]);

          const missing = [
            ...Array.filter(replacedByTheHunk, (snippet) => !String.includes(snippet)(provider)),
            ...Array.filter(readsSnapshotsUnderCwd, (snippet) => !String.includes(snippet)(kit)),
          ];

          expect(missing, review).toStrictEqual([]);
        }),
    );
  });
});
