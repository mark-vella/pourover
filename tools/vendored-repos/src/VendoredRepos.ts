import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Yaml from "effect/encoding/Yaml";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

type PinSource = "runtime" | "development" | "overrides";

/** Descriptor mapping one vendored package manifest under `repos/` to its pin in `pnpm-workspace.yaml`. */
export type VendoredPackage = {
  readonly repo: string;
  readonly packageJson: string;
  readonly pinnedIn: PinSource;
  readonly name: string;
};

/** List of all vendored packages tracked against `pnpm-workspace.yaml` pins. */
export const vendoredPackages: ReadonlyArray<VendoredPackage> = [
  { repo: "alchemy", packageJson: "packages/alchemy/package.json", pinnedIn: "runtime", name: "alchemy" },
  {
    repo: "alchemy",
    packageJson: "packages/better-auth/package.json",
    pinnedIn: "runtime",
    name: "@alchemy.run/better-auth",
  },
  { repo: "alchemy", packageJson: "packages/acme/package.json", pinnedIn: "runtime", name: "@alchemy.run/acme" },
  {
    repo: "alchemy",
    packageJson: "packages/cloudflare/package.json",
    pinnedIn: "runtime",
    name: "@alchemy.run/cloudflare",
  },
  { repo: "alchemy", packageJson: "packages/docker/package.json", pinnedIn: "runtime", name: "@alchemy.run/docker" },
  { repo: "alchemy", packageJson: "packages/domain/package.json", pinnedIn: "runtime", name: "@alchemy.run/domain" },
  { repo: "alchemy", packageJson: "packages/drizzle/package.json", pinnedIn: "runtime", name: "@alchemy.run/drizzle" },
  { repo: "alchemy", packageJson: "packages/github/package.json", pinnedIn: "runtime", name: "@alchemy.run/github" },
  {
    repo: "alchemy",
    packageJson: "packages/planetscale/package.json",
    pinnedIn: "runtime",
    name: "@alchemy.run/planetscale",
  },
  { repo: "alchemy", packageJson: "packages/sql/package.json", pinnedIn: "runtime", name: "@alchemy.run/sql" },
  {
    repo: "alchemy",
    packageJson: "packages/alchemy-test/package.json",
    pinnedIn: "development",
    name: "@alchemy.run/test",
  },
  { repo: "effect", packageJson: "packages/effect/package.json", pinnedIn: "runtime", name: "effect" },
  {
    repo: "effect",
    packageJson: "packages/platform/browser/package.json",
    pinnedIn: "runtime",
    name: "@effect/platform-browser",
  },
  {
    repo: "effect",
    packageJson: "packages/platform/node/package.json",
    pinnedIn: "runtime",
    name: "@effect/platform-node",
  },
  {
    repo: "effect",
    packageJson: "packages/platform/node-shared/package.json",
    pinnedIn: "overrides",
    name: "@effect/platform-node-shared",
  },
  { repo: "effect", packageJson: "packages/sql/pg/package.json", pinnedIn: "runtime", name: "@effect/sql-pg" },
  {
    repo: "effect",
    packageJson: "packages/sql/sqlite-do/package.json",
    pinnedIn: "runtime",
    name: "@effect/sql-sqlite-do",
  },
  { repo: "effect", packageJson: "packages/vitest/package.json", pinnedIn: "development", name: "@effect/vitest" },
  {
    repo: "effect",
    packageJson: "packages/ui/devtools/package.json",
    pinnedIn: "development",
    name: "@effect/ui-devtools",
  },
  { repo: "drizzle-orm", packageJson: "drizzle-orm/package.json", pinnedIn: "runtime", name: "drizzle-orm" },
  { repo: "drizzle-orm", packageJson: "drizzle-kit/package.json", pinnedIn: "development", name: "drizzle-kit" },
];

const PinRecord = Schema.Record(Schema.String, Schema.String);

const Workspace = Schema.Struct({
  catalogs: Schema.Struct({ runtime: PinRecord, development: PinRecord }),
  overrides: PinRecord.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
});

/** Map of pin source tables (`runtime`, `development`, `overrides`) to package version pins. */
export type Pins = Record.ReadonlyRecord<PinSource, Record.ReadonlyRecord<string, string>>;

const PackageJson = Schema.fromJsonString(Schema.Struct({ name: Schema.String, version: Schema.String }));

const decodeWorkspace = Schema.decodeUnknownEffect(Workspace);

const decodePackageJson = Schema.decodeUnknownEffect(PackageJson);

/** Failure raised when `pnpm-workspace.yaml` cannot be parsed as YAML. */
export class WorkspaceYamlInvalid extends Schema.TaggedError<WorkspaceYamlInvalid, { readonly brand: unique symbol }>()(
  "WorkspaceYamlInvalid",
  { workspace: Schema.String, cause: Schema.Defect() },
) {
  override get message() {
    return `Could not parse ${this.workspace} as YAML. Fix the YAML syntax in ${this.workspace} and try again.`;
  }
}

/** Failure raised when a vendored `package.json` fails schema decoding. */
export class VendoredPackageJsonInvalid extends Schema.TaggedError<
  VendoredPackageJsonInvalid,
  { readonly brand: unique symbol }
>()("VendoredPackageJsonInvalid", { packageJson: Schema.String, cause: Schema.Defect() }) {
  override get message() {
    return `Could not decode ${this.packageJson} as a package manifest with name and version. Repair ${this.packageJson} and try again.`;
  }
}

/** Failure raised when git history has no `git-subtree-split` trailer for a commit-pinned vendored repo. */
export class SubtreeHistoryMissing extends Schema.TaggedError<
  SubtreeHistoryMissing,
  { readonly brand: unique symbol }
>()("SubtreeHistoryMissing", { repo: Schema.String, root: Schema.String }) {
  override get message() {
    return `No git-subtree-split trailer for repos/${this.repo} in the git history of ${this.root}. Fetch full git history (for example \`git fetch --unshallow\`) and try again.`;
  }
}

/** Failure raised when a `git` subprocess exits with a non-zero status. */
export class GitCommandFailed extends Schema.TaggedError<GitCommandFailed, { readonly brand: unique symbol }>()(
  "GitCommandFailed",
  { root: Schema.String, args: Schema.Array(Schema.String), exitCode: Schema.Int, stderr: Schema.String },
) {
  override get message() {
    return `git ${Array.join(this.args, " ")} in ${this.root} exited ${this.exitCode}: ${String.trim(this.stderr)}. Check the repository state and try again.`;
  }
}

/** Record describing a mismatch between a package's workspace pin and its vendored copy. */
export type Drift = {
  readonly name: string;
  readonly pinned: Option.Option<string>;
  readonly vendored: string;
};

const snapshotCommit = /-([0-9a-f]{7,40})$/u;

type Expected = {
  readonly version: string;
  readonly maybeCommit: Option.Option<string>;
};

// What a pin says the vendored package.json holds: a release version or `<version>-<sha>`.
const expectedOf = (pin: string): Expected => ({
  version: String.replace(pin, snapshotCommit, ""),
  maybeCommit: Function.pipe(pin, String.match(snapshotCommit), Option.flatMap(Array.get(1))),
});

const overrideTarget = (selector: string) => {
  const start = Function.pipe(
    selector,
    String.lastIndexOf(">"),
    Option.match({ onNone: () => 0, onSome: (index) => index + 1 }),
  );

  const target = String.slice(selector, start);

  // The version's `@` is searched from the second character, so a scope's leading `@` is not taken for it.
  return Function.pipe(
    target,
    String.slice(1),
    String.indexOf("@"),
    Option.match({
      onNone: () => target,
      onSome: (versionAt) => String.slice(target, 0, versionAt + 1),
    }),
  );
};

/** Reads and decodes runtime, development, and override dependency pins from `pnpm-workspace.yaml` under `root`. */
export const readPins = Effect.fn("VendoredRepos.readPins")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspace = path.join(root, "pnpm-workspace.yaml");
  const text = yield* fs.readFileString(workspace);

  const parsed = yield* Effect.fromResult(Yaml.parse(text)).pipe(
    Effect.mapError((cause) => WorkspaceYamlInvalid.make({ workspace, cause })),
  );

  const { catalogs, overrides } = yield* decodeWorkspace(parsed);

  return { ...catalogs, overrides: Record.mapKeys(overrides, overrideTarget) } satisfies Pins;
});

const repositoryLocalEnvironment = {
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

/** Runs `git` with `args` scoped strictly to `root`, clearing inherited worktree hook variables. */
export const runGit = Effect.fn("VendoredRepos.runGit")(function* (root: string, args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;

  const command = ChildProcess.make("git", args, {
    cwd: root,
    env: { ...repositoryLocalEnvironment, GIT_CEILING_DIRECTORIES: path.dirname(root) },
    extendEnv: true,
  });

  return yield* spawner.spawn(command).pipe(
    Effect.flatMap((handle) =>
      Effect.all(
        [
          handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
          handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      ),
    ),
    Effect.scoped,
    Effect.filterOrFail(
      (result) => result[2] === 0,
      ([, stderr, exitCode]) => GitCommandFailed.make({ root, args, exitCode, stderr }),
    ),
    Effect.map(([stdout]) => stdout),
  );
});

const subtreeSplit = (root: string, repo: string) =>
  runGit(root, [
    "log",
    "-1",
    "--format=%(trailers:key=git-subtree-split,valueonly)",
    `--grep=^git-subtree-dir: repos/${repo}/*$`,
  ]).pipe(
    Effect.map(String.trim),
    Effect.filterOrFail(
      (split) => split !== "",
      () => SubtreeHistoryMissing.make({ repo, root }),
    ),
  );

/** Compares each vendored package manifest under `root` against `pins` and returns every drift entry. */
export const findDrift = Effect.fn("VendoredRepos.findDrift")(function* (
  root: string,
  pins: Pins,
  packages: ReadonlyArray<VendoredPackage>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  return yield* Effect.forEach(
    packages,
    (entry) =>
      Effect.gen(function* () {
        const packageJson = path.join(root, "repos", entry.repo, entry.packageJson);
        const text = yield* fs.readFileString(packageJson);

        const vendored = yield* decodePackageJson(text).pipe(
          Effect.mapError((cause) => VendoredPackageJsonInvalid.make({ packageJson, cause })),
        );

        const maybePinned = Record.get(pins[entry.pinnedIn], entry.name);
        const label = `${vendored.name}@${vendored.version}`;

        if (Option.isNone(maybePinned)) {
          return Option.some<Drift>({ name: entry.name, pinned: maybePinned, vendored: label });
        }

        const pinned = maybePinned.value;
        const expected = expectedOf(pinned);
        const sameRelease = vendored.name === entry.name && expected.version === vendored.version;

        if (Option.isNone(expected.maybeCommit)) {
          return sameRelease
            ? Option.none<Drift>()
            : Option.some<Drift>({ name: entry.name, pinned: maybePinned, vendored: label });
        }

        const commit = expected.maybeCommit.value;
        const split = yield* subtreeSplit(root, entry.repo);

        return sameRelease && String.startsWith(split, commit)
          ? Option.none<Drift>()
          : Option.some<Drift>({ name: entry.name, pinned: maybePinned, vendored: `${label} at ${split}` });
      }),
    { concurrency: 1 },
  ).pipe(Effect.map(Array.getSomes));
});

// A backticked path that ends in `/`, such as `.agents/skills/effect-program-design/`.
const namedFolder = /`(?<folder>[\w.@-][\w.@/-]*)\/`/g;

/** Finds folders outside `repos/` holding or named by an `UPSTREAM.md` that are missing an upstream `LICENSE`, sorted. */
export const findUnlicensedCopies = Effect.fn("VendoredRepos.findUnlicensedCopies")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const listed = yield* runGit(root, ["ls-files", "-z", "--", "*UPSTREAM.md"]);

  const records = Function.pipe(
    listed,
    String.split("\0"),
    Array.filter((file) => !String.isEmpty(file) && !String.startsWith(file, "repos/")),
  );

  const named = yield* Effect.forEach(
    records,
    (record) =>
      fs.readFileString(path.join(root, record)).pipe(
        Effect.map((text) =>
          Function.pipe(
            text,
            String.matchAll(namedFolder),
            Array.fromIterable,
            Array.map((match) => Option.fromNullishOr(match.groups?.folder)),
            Array.getSomes,
          ),
        ),
      ),
    { concurrency: 1 },
  );

  const isFolder = (folder: string) =>
    fs.stat(path.join(root, folder)).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.orElseSucceed(() => false),
    );

  const candidates = Array.dedupe([...Array.map(records, (record) => path.dirname(record)), ...Array.flatten(named)]);
  const folders = yield* Effect.filter(candidates, isFolder);

  return yield* Effect.filter(folders, (folder: string) =>
    fs.exists(path.join(root, folder, "LICENSE")).pipe(Effect.map((exists) => !exists)),
  ).pipe(Effect.map(Array.sort(Order.String)));
});
