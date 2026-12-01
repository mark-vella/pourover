import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";

import { documents, folder, textOf } from "./OnboardingOpenApi.ts";

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  // This module is `tools/openapi/src/main.ts`, so the checkout is three folders up, wherever the process started.
  const root = yield* path.fromFileUrl(new URL("../../../", import.meta.url));

  yield* fs.makeDirectory(path.join(root, folder), { recursive: true });

  yield* Effect.forEach(
    documents,
    (document) =>
      textOf(document).pipe(
        Effect.flatMap((text) => fs.writeFileString(path.join(root, document.file), text)),
        Effect.andThen(Console.log(`openapi: wrote ${document.file}`)),
      ),
    { concurrency: 1 },
  );
});

main.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
