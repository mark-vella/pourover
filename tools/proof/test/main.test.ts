import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { runGit } from "../src/Git.ts";
import { commitFiles, makeRepo } from "./support/gitRepo.ts";

// pnpm proof verify, started in cwd. With no receipt it names the commit it checked, so the line shows which
// repository the command found.
const verifyIn = Effect.fnUntraced(function* (cwd: string, env: Record<string, string> = {}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  const main = yield* path.fromFileUrl(new URL("../src/main.ts", import.meta.url));

  const [stderr, exitCode] = yield* Effect.scoped(
    Effect.flatMap(
      spawner.spawn(ChildProcess.make("node", [main, "verify"], { cwd, env, extendEnv: true })),
      (handle) =>
        Effect.all([handle.stderr.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode], {
          concurrency: "unbounded",
        }),
    ),
  );

  return { exitCode, stderr };
});

describe("pnpm proof", () => {
  it.layer(NodeServices.layer)((node) => {
    node.effect(
      "finds its repository when started in a folder inside it",
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const { root, commit } = yield* makeRepo({ "tools/proof/package.json": "{}\n" });

          const result = yield* verifyIn(path.join(root, "tools", "proof"));

          expect(result.stderr).toContain(`proof: no passing local run for ${commit}`);
          expect(result.exitCode).toBe(1);
        }),
      30_000,
    );

    node.effect(
      "checks the linked worktree it was started in, from a folder inside it, whatever GIT_DIR a hook exports",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { root } = yield* makeRepo({ "tools/proof/package.json": "{}\n" });
          const parent = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-linked-" });
          const linked = path.join(parent, "linked");

          yield* runGit({ root, args: ["worktree", "add", "--quiet", "-b", "linked", linked] });

          const commit = yield* commitFiles(linked, { "tools/proof/note.txt": "linked\n" });
          const result = yield* verifyIn(path.join(linked, "tools", "proof"), { GIT_DIR: path.join(root, ".git") });

          expect(result.stderr).toContain(`proof: no passing local run for ${commit}`);
          expect(result.exitCode).toBe(1);
        }),
      30_000,
    );
  });
});
