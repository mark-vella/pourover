import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

const review =
  "The vendored Domain Durable Object host no longer lists an aggregate instance in its backfill directory before it " +
  "decides a command, or that code moved. Read the vendored send and job callback first: upstream may now list only " +
  "an accepted decision, as its in-memory host does, without calling the directory inside the exclusive section. " +
  "If so, remove the registration hunk from patches/@alchemy.run__domain@2.0.0-beta.86.patch and run " +
  "`pnpm --filter @pourover/infra exec vitest run test/local/account-deletion.test.ts test/local/domain-erasure.test.ts`. " +
  "Remove it only if the rejected-command case and the overlapped and failed listings pass without it, so upstream " +
  "never lists again an instance an erase unlisted. Keep the queue and erasure hunks until their own checks retire them " +
  "(docs/guides/domain-jurisdiction-patch.md).";

describe("@alchemy.run/domain registration patch", () => {
  it.layer(NodeServices.layer)((withFiles) => {
    withFiles.effect("is still needed: the vendored host lists an instance before decide, for any command", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* path.fromFileUrl(new URL("../../../repos/alchemy/packages/", import.meta.url));

        const host = yield* fs.readFileString(path.join(root, "domain/src/DurableObjects.ts"));

        const sendListsFirst =
          /ensureRegistered\(\s*net,\s*\{\s*source:\s*kit\.name,\s*id\s*\}\s*\);\s*const\s*\{\s*sent,\s*kick\s*\}\s*=\s*yield\*\s*exclusively\(\s*commit\(/.test(
            host,
          );

        const jobListsFirst =
          /ensureRegistered\(\s*net,\s*\{\s*source:\s*kit\.name,\s*id:\s*job\.id\s*\}\s*\);\s*const\s+kick\s*=\s*yield\*\s*exclusively\(/.test(
            host,
          );

        expect({ sendListsFirst, jobListsFirst }, review).toStrictEqual({
          sendListsFirst: true,
          jobListsFirst: true,
        });
      }),
    );
  });
});
