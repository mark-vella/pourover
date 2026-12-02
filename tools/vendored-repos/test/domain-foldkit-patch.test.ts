import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { ambiguity, ambiguousAnchors } from "./support/ambiguousAnchors.ts";

const review =
  "The vendored Domain Foldkit adapter no longer builds its Commands with `execute` or its watch as a raw Subscription " +
  "entry, so upstream may now target the Foldkit release that Blocks and Effect Layers (foldkit#1655) landed in. Read " +
  "the vendored `commandDefinitions`, `queryDefinition` and `watchRead` in Foldkit.ts. If upstream builds Commands " +
  "with a `handler` constructor and returns a watch entry that a Block's `makeSubscriptions` hosts, remove the " +
  "Foldkit.ts hunks from patches/@alchemy.run__domain@2.0.0-beta.87.patch and run " +
  "`pnpm --filter @pourover/www-app test`, then the local `www-app.test.ts` from apps/infra. " +
  "Remove them only if `subscription.test.ts` and `progress-watch.test.ts` still pass. Otherwise re-derive the hunks " +
  "from the new source.";

const replacedByTheHunk = [
  "      messages: [Message],\n      execute: Effect.fn(\n        function* ({ target, input, commandId }) {",
  "    messages: [Message],\n    execute: Effect.fn(\n      function* ({ input, requestId, atLeast, after, take }) {",
  "    dependenciesToStream: ({ key, isEnabled }: { key: string; isEnabled: boolean }) =>\n      isEnabled",
];

describe("@alchemy.run/domain Foldkit patch", () => {
  it.layer(NodeServices.layer)((withFiles) => {
    withFiles.effect("is still needed: the vendored adapter builds Commands with execute and a raw watch entry", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* path.fromFileUrl(new URL("../../../repos/alchemy/packages/domain/src/", import.meta.url));

        const adapter = yield* fs.readFileString(path.join(root, "Foldkit.ts"));

        expect(ambiguousAnchors(adapter, replacedByTheHunk), ambiguity).toStrictEqual([]);

        const missing = Array.filter(replacedByTheHunk, (snippet) => !String.includes(snippet)(adapter));

        expect(missing, review).toStrictEqual([]);
      }),
    );
  });
});
