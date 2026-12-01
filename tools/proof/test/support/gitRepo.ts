import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Record from "effect/Record";

import { gitLine, runGit } from "../../src/Git.ts";

// A throwaway repository with one commit holding the given files.
export const makeRepo = Effect.fnUntraced(function* (files: globalThis.Record<string, string>) {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-repo-" });

  yield* runGit({ root, args: ["init", "--quiet", "--initial-branch=main"] });
  yield* runGit({ root, args: ["config", "user.email", "proof@example.com"] });
  yield* runGit({ root, args: ["config", "user.name", "Proof Test"] });
  yield* runGit({ root, args: ["config", "commit.gpgsign", "false"] });

  const commit = yield* commitFiles(root, files);

  return { root, commit };
});

export const writeFiles = Effect.fnUntraced(function* (root: string, files: globalThis.Record<string, string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  yield* Effect.forEach(
    Record.toEntries(files),
    ([file, text]) =>
      Effect.gen(function* () {
        const target = path.join(root, file);

        yield* fs.makeDirectory(path.dirname(target), { recursive: true });
        yield* fs.writeFileString(target, text);
      }),
    { concurrency: 1 },
  );
});

export const commitFiles = Effect.fnUntraced(function* (root: string, files: globalThis.Record<string, string>) {
  yield* writeFiles(root, files);
  yield* runGit({ root, args: ["add", "--all"] });
  yield* runGit({ root, args: ["commit", "--quiet", "--allow-empty", "-m", "change"] });

  return yield* gitLine({ root, args: ["rev-parse", "HEAD"] });
});
