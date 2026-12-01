import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { slowestLocalFiles } from "../../vitest.config.ts";

describe("slowestLocalFiles", () => {
  it.layer(NodeServices.layer)((files) => {
    files.effect("names only test files that exist, since a name no file has is skipped without a word", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* path.fromFileUrl(new URL("../../", import.meta.url));

        const missing = yield* Effect.filter(
          slowestLocalFiles,
          (name) => Effect.map(fs.exists(path.join(root, name)), (exists) => !exists),
          { concurrency: 1 },
        );

        expect({ listed: Array.isReadonlyArrayNonEmpty(slowestLocalFiles), missing }).toEqual({
          listed: true,
          missing: [],
        });
      }),
    );
  });
});
