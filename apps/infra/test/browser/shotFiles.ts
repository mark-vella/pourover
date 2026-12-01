import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Path from "effect/Path";
import * as String from "effect/String";

import { isShotFile } from "./shotName.ts";

// The checkout's shots/ folder, where `pnpm shots` writes `<width>-<screen>.png` and `pnpm pr-media` reads them.
export const shotsFolder = Effect.gen(function* () {
  const path = yield* Path.Path;

  return yield* path.fromFileUrl(new URL("../../../../shots", import.meta.url));
});

/** The `<width>-<screen>.png` files in `folder`, sorted; none when the folder does not exist. */
export const shotsIn = Effect.fnUntraced(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;

  const names = yield* fs
    .readDirectory(folder)
    .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed<ReadonlyArray<string>>([])));

  return Function.pipe(names, Array.filter(isShotFile), Array.sort(String.Order));
});

/** Removes the `<width>-<screen>.png` files in `folder`, and nothing else there, and answers how many. */
export const removeShots = Effect.fnUntraced(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const names = yield* shotsIn(folder);

  yield* Effect.forEach(names, (name) => fs.remove(path.join(folder, name)), { concurrency: 1, discard: true });

  return names.length;
});
