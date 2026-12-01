import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

const review =
  "The vendored Domain Durable Object queue changed its busy return or its lease release. Upstream may now keep a wake " +
  "for a busy drain. Run `pnpm --filter @pourover/infra exec vitest run test/local/redelivery.test.ts " +
  "test/local/queue-faults.test.ts` with the queue hunks removed from patches/@alchemy.run__domain@2.0.0-beta.86.patch. " +
  "Remove only the queue hunks, and only if every queue case in both files passes without them, including view " +
  "outbox, combined failure, ended-pass kick and lost-answer restart. Keep the erasure hunks and the patch entry " +
  "until their own check retires them (docs/guides/domain-jurisdiction-patch.md).";

describe("@alchemy.run/domain queue wake patch", () => {
  it.layer(NodeServices.layer)((withFiles) => {
    withFiles.effect(
      "is still needed: the vendored queue returns from a busy lease and deletes the lease blindly",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* path.fromFileUrl(new URL("../../../repos/alchemy/packages/", import.meta.url));

          const host = yield* fs.readFileString(path.join(root, "domain/src/DurableObjects.ts"));
          const queueSource = /const queue = <Row>\(.*?\n\/\/ ----/su.exec(host)?.[0] ?? "";

          const returnsWhenBusy = String.includes("if (!(yield* acquire)) return;")(queueSource);

          const deletesLeaseBlindly = String.includes(
            "Effect.ensuring(state.storage.delete(lease).pipe(Effect.ignore))",
          )(queueSource);

          expect({ returnsWhenBusy, deletesLeaseBlindly }, review).toStrictEqual({
            returnsWhenBusy: true,
            deletesLeaseBlindly: true,
          });
        }),
    );
  });
});
