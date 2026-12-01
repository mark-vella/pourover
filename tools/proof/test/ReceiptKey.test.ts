import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";

import { keyOf } from "../src/ReceiptKey.ts";
import { commitFiles, makeRepo } from "./support/gitRepo.ts";

const base = { "src/main.ts": "export const a = 1;\n", "README.md": "# Readme\n", "docs/guide.md": "Guide\n" };

describe("the receipt key", () => {
  it.layer(Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto))((repo) => {
    repo.effect("stays the same when a commit changes only Markdown and docs/", () =>
      Effect.gen(function* () {
        const { root, commit } = yield* makeRepo(base);
        const before = yield* keyOf({ root, commit });

        const after = yield* commitFiles(root, {
          "README.md": "# Readme, edited\n",
          "docs/guide.md": "Guide, edited\n",
          "apps/web/AGENTS.md": "New rules\n",
        });

        const key = yield* keyOf({ root, commit: after });

        assert.strictEqual(key, before);
      }),
    );

    repo.effect("changes when a commit changes code or adds a file", () =>
      Effect.gen(function* () {
        const { root, commit } = yield* makeRepo(base);
        const before = yield* keyOf({ root, commit });
        const edited = yield* commitFiles(root, { "src/main.ts": "export const a = 2;\n" });
        const editedKey = yield* keyOf({ root, commit: edited });
        const added = yield* commitFiles(root, { "test/planted.test.ts": "test('x', () => {});\n" });
        const addedKey = yield* keyOf({ root, commit: added });

        assert.notStrictEqual(editedKey, before);
        assert.notStrictEqual(addedKey, editedKey);
      }),
    );

    repo.effect("is a 64-character hex digest that two clones of one tree share", () =>
      Effect.gen(function* () {
        const first = yield* makeRepo(base);
        const second = yield* makeRepo(base);
        const firstKey = yield* keyOf(first);
        const secondKey = yield* keyOf(second);

        assert.match(firstKey, /^[0-9a-f]{64}$/);
        assert.strictEqual(firstKey, secondKey);
      }),
    );
  });
});
