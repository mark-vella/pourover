import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

const review =
  "The vendored Domain Durable Object queue changed how its drain deletes a processed row or lets go of its lease. " +
  "Upstream may now check that the drain still holds the lease, as the Domain patch's queue hunks do. Remove the " +
  "queue hunks from patches/@alchemy.run__domain@2.0.0-beta.88.patch and run the queue cases of " +
  "`pnpm --filter @pourover/backend exec vitest run test/support/InProcessCloudflare.test.ts` (slow, overlap, " +
  "takeover, stale owner, stored leases and cleanup Cause) and of `pnpm --filter @pourover/infra exec vitest run " +
  "test/local/redelivery.test.ts test/local/queue-faults.test.ts`. Remove only the queue hunks, and only if every " +
  "queue case passes without them. Keep the erasure hunks and the patch entry until their own check retires them " +
  "(docs/guides/domain-jurisdiction-patch.md).";

describe("@alchemy.run/domain queue lease patch", () => {
  it.layer(NodeServices.layer)((withFiles) => {
    withFiles.effect(
      "is still needed: the vendored queue deletes each row and its lease without checking that its drain holds it",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* path.fromFileUrl(new URL("../../../repos/alchemy/packages/", import.meta.url));

          const host = yield* fs.readFileString(path.join(root, "domain/src/DurableObjects.ts"));
          const queueSource = /const queue = Effect\.fn\(function\* <Row>\(.*?\n\/\/ ----/su.exec(host)?.[0] ?? "";

          const acknowledgesBlindly = /yield\* process\(row\);\s*yield\* state\.storage\.delete\(key\);/u.test(
            queueSource,
          );

          const releasesBlindly = /Effect\.ensuring\(state\.storage\.delete\(lease\)\.pipe\(Effect\.ignore\)\)/u.test(
            queueSource,
          );

          expect({ acknowledgesBlindly, releasesBlindly }, review).toStrictEqual({
            acknowledgesBlindly: true,
            releasesBlindly: true,
          });
        }),
    );
  });
});
