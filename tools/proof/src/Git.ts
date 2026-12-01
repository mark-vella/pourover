import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

export class GitCommandFailed extends Schema.TaggedError<GitCommandFailed, { readonly brand: unique symbol }>()(
  "GitCommandFailed",
  {
    root: Schema.String,
    args: Schema.Array(Schema.String),
    exitCode: Schema.Int,
    stderr: Schema.String,
  },
) {}

// A git hook exports GIT_DIR and friends, which would send every call to the pushing worktree's git directory
// whatever the cwd (copied from runGit in tools/vendored-repos/src/VendoredRepos.ts).
export const repositoryLocalEnvironment = {
  GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
  GIT_CONFIG: undefined,
  GIT_CONFIG_PARAMETERS: undefined,
  GIT_CONFIG_COUNT: undefined,
  GIT_OBJECT_DIRECTORY: undefined,
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_IMPLICIT_WORK_TREE: undefined,
  GIT_GRAFT_FILE: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_NO_REPLACE_OBJECTS: undefined,
  GIT_REPLACE_REF_BASE: undefined,
  GIT_PREFIX: undefined,
  GIT_SHALLOW_FILE: undefined,
  GIT_COMMON_DIR: undefined,
};

// No refs/replace ref may stand another commit's tree in for the one git pushes, whose files the key must list.
const gitEnvironment = { ...repositoryLocalEnvironment, GIT_NO_REPLACE_OBJECTS: "1" };

const spawnGit = Effect.fnUntraced(function* ({
  root,
  args,
  env,
}: {
  readonly root: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Record<string, string | undefined>;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const command = ChildProcess.make("git", args, { cwd: root, env, extendEnv: true });

  const [stdout, stderr, exitCode] = yield* Effect.scoped(
    Effect.flatMap(spawner.spawn(command), (handle) =>
      Effect.all(
        [
          handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
          handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      ),
    ),
  );

  if (exitCode !== 0) {
    return yield* GitCommandFailed.make({ root, args, exitCode, stderr });
  }

  return stdout;
});

// git runs in root and never looks for a repository above it.
export const runGit = Effect.fn("Proof.runGit")(function* ({
  root,
  args,
}: {
  readonly root: string;
  readonly args: ReadonlyArray<string>;
}) {
  const path = yield* Path.Path;

  return yield* spawnGit({ root, args, env: { ...gitEnvironment, GIT_CEILING_DIRECTORIES: path.dirname(root) } });
});

export const gitLine = Effect.fn("Proof.gitLine")(function* (input: {
  readonly root: string;
  readonly args: ReadonlyArray<string>;
}) {
  const stdout = yield* runGit(input);

  return String.trim(stdout);
});

// The working tree the command was started in, from any folder inside it, as git itself finds it.
export const worktreeRoot = Effect.fn("Proof.worktreeRoot")(function* () {
  const path = yield* Path.Path;
  const cwd = path.resolve(".");
  const root = yield* spawnGit({ root: cwd, args: ["rev-parse", "--show-toplevel"], env: gitEnvironment });

  return String.trim(root);
});

// The git directory every worktree of a clone shares, outside every working tree.
export const commonDirectory = Effect.fn("Proof.commonDirectory")(function* ({ root }: { readonly root: string }) {
  const path = yield* Path.Path;
  const common = yield* gitLine({ root, args: ["rev-parse", "--git-common-dir"] });

  return path.resolve(root, common);
});
