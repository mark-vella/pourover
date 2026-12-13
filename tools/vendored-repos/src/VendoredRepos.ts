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

export type VendoredPackage = {
  readonly repo: string;
  readonly packageJson: string;
  readonly pinnedIn: PinSource;
  readonly name: string;
};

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
  { repo: "drizzle-orm", packageJson: "drizzle-orm/package.json", pinnedIn: "runtime", name: "drizzle-orm" },
  { repo: "drizzle-orm", packageJson: "drizzle-kit/package.json", pinnedIn: "development", name: "drizzle-kit" },
  { repo: "effect-ui", packageJson: "packages/ui/package.json", pinnedIn: "runtime", name: "@effect/ui" },
  {
    repo: "effect-ui",
    packageJson: "packages/ui-kit/package.json",
    pinnedIn: "development",
    name: "@effect/ui-kit",
  },
  {
    repo: "effect-ui",
    packageJson: "packages/ui-devtools/package.json",
    pinnedIn: "development",
    name: "@effect/ui-devtools",
  },
  { repo: "foldkit", packageJson: "packages/foldkit/package.json", pinnedIn: "runtime", name: "foldkit" },
  { repo: "foldkit", packageJson: "packages/ui/package.json", pinnedIn: "runtime", name: "@foldkit/ui" },
  {
    repo: "foldkit",
    packageJson: "packages/devtools/package.json",
    pinnedIn: "development",
    name: "@foldkit/devtools",
  },
  {
    repo: "foldkit",
    packageJson: "packages/devtools-mcp/package.json",
    pinnedIn: "development",
    name: "@foldkit/devtools-mcp",
  },
  {
    repo: "foldkit",
    packageJson: "packages/oxlint-plugin-foldkit/package.json",
    pinnedIn: "development",
    name: "@foldkit/oxlint-plugin",
  },
  {
    repo: "foldkit",
    packageJson: "packages/vite-plugin-foldkit/package.json",
    pinnedIn: "development",
    name: "@foldkit/vite-plugin",
  },
];

const PinRecord = Schema.Record(Schema.String, Schema.String);

const Workspace = Schema.Struct({
  catalogs: Schema.Struct({ runtime: PinRecord, development: PinRecord }),
  overrides: PinRecord.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
});

export type Pins = Record.ReadonlyRecord<PinSource, Record.ReadonlyRecord<string, string>>;

const PackageJson = Schema.fromJsonString(Schema.Struct({ name: Schema.String, version: Schema.String }));

const decodeWorkspace = Schema.decodeUnknownEffect(Workspace);

const decodePackageJson = Schema.decodeUnknownEffect(PackageJson);

export class WorkspaceYamlInvalid extends Schema.TaggedError<WorkspaceYamlInvalid, { readonly brand: unique symbol }>()(
  "WorkspaceYamlInvalid",
  { workspace: Schema.String, cause: Schema.Defect() },
) {}

export class VendoredPackageJsonInvalid extends Schema.TaggedError<
  VendoredPackageJsonInvalid,
  { readonly brand: unique symbol }
>()("VendoredPackageJsonInvalid", { packageJson: Schema.String, cause: Schema.Defect() }) {}

export class SubtreeHistoryMissing extends Schema.TaggedError<
  SubtreeHistoryMissing,
  { readonly brand: unique symbol }
>()("SubtreeHistoryMissing", { repo: Schema.String, root: Schema.String, message: Schema.String }) {}

export class GitCommandFailed extends Schema.TaggedError<GitCommandFailed, { readonly brand: unique symbol }>()(
  "GitCommandFailed",
  { root: Schema.String, args: Schema.Array(Schema.String), exitCode: Schema.Int, stderr: Schema.String },
) {}

export type Drift = {
  readonly name: string;
  readonly pinned: string | undefined;
  readonly vendored: string;
};

const snapshotCommit = /-(?:canary\.)?([0-9a-f]{7,40})$/u;

const pkgPrNewSnapshot = /^https:\/\/pkg\.pr\.new\/[^/]+\/[^/]+\/(.+)@([0-9a-f]{7,40})$/u;

// A pkg.pr.new snapshot is published from the repository's own package.json, which reads 0.0.0.
const pkgPrNewVersion = "0.0.0";

type Expected = {
  readonly name: string;
  readonly version: string;
  readonly commit: Option.Option<string>;
};

// What a pin says the vendored package.json holds: a release version, `<version>-<sha>` or
// `<version>-canary.<sha>`, or `https://pkg.pr.new/<owner>/<repo>/<name>@<sha>`.
const expectedOf = (name: string, pin: string): Expected => {
  const pkgPrNew = Function.pipe(
    String.match(pkgPrNewSnapshot)(pin),
    Option.flatMap((match) => Option.all([Array.get(match, 1), Array.get(match, 2)])),
  );

  if (Option.isSome(pkgPrNew)) {
    const [published, commit] = pkgPrNew.value;

    return { name: published, version: pkgPrNewVersion, commit: Option.some(commit) };
  }

  return {
    name,
    version: String.replace(snapshotCommit, "")(pin),
    commit: Function.pipe(
      String.match(snapshotCommit)(pin),
      Option.flatMap((match) => Array.get(match, 1)),
    ),
  };
};

const overrideTarget = (selector: string) => {
  const start = Option.match(String.lastIndexOf(">")(selector), { onNone: () => 0, onSome: (index) => index + 1 });
  const target = String.slice(start)(selector);

  // The version's `@` is searched from the second character, so a scope's leading `@` is not taken for it.
  return Option.match(String.indexOf("@")(String.slice(1)(target)), {
    onNone: () => target,
    onSome: (versionAt) => String.slice(0, versionAt + 1)(target),
  });
};

export const readPins = Effect.fn("VendoredRepos.readPins")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspace = path.join(root, "pnpm-workspace.yaml");
  const text = yield* fs.readFileString(workspace);

  const parsed = yield* Effect.try({
    try: () => Yaml.parse(text),
    catch: (cause) => WorkspaceYamlInvalid.make({ workspace, cause }),
  });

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

export const runGit = Effect.fn("VendoredRepos.runGit")(function* (root: string, args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;

  const command = ChildProcess.make("git", args, {
    cwd: root,
    env: { ...repositoryLocalEnvironment, GIT_CEILING_DIRECTORIES: path.dirname(root) },
    extendEnv: true,
  });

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

const subtreeSplit = Effect.fn("VendoredRepos.subtreeSplit")(function* (root: string, repo: string) {
  const output = yield* runGit(root, [
    "log",
    "-1",
    "--format=%(trailers:key=git-subtree-split,valueonly)",
    `--grep=^git-subtree-dir: repos/${repo}/*$`,
  ]);

  const split = String.trim(output);

  if (split === "") {
    return yield* SubtreeHistoryMissing.make({
      repo,
      root,
      message: `No git-subtree-split trailer for repos/${repo} in the git history of ${root}. A commit snapshot pin, <version>-<sha>, <version>-canary.<sha> or https://pkg.pr.new/<owner>/<repo>/<name>@<sha>, is checked against the latest subtree squash commit, so a shallow clone that ends before that commit cannot pass.`,
    });
  }

  return split;
});

export const findDrift = Effect.fn("VendoredRepos.findDrift")(function* (
  root: string,
  pins: Pins,
  packages: ReadonlyArray<VendoredPackage>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const compared = yield* Effect.forEach(
    packages,
    (entry) =>
      Effect.gen(function* () {
        const packageJson = path.join(root, "repos", entry.repo, entry.packageJson);
        const text = yield* fs.readFileString(packageJson);

        const vendored = yield* decodePackageJson(text).pipe(
          Effect.mapError((cause) => VendoredPackageJsonInvalid.make({ packageJson, cause })),
        );

        const pinned = pins[entry.pinnedIn][entry.name];
        const label = `${vendored.name}@${vendored.version}`;

        if (pinned === undefined) {
          return Option.some<Drift>({ name: entry.name, pinned, vendored: label });
        }

        const expected = expectedOf(entry.name, pinned);

        const sameRelease =
          vendored.name === entry.name && expected.name === entry.name && expected.version === vendored.version;

        if (Option.isNone(expected.commit)) {
          return sameRelease ? Option.none<Drift>() : Option.some<Drift>({ name: entry.name, pinned, vendored: label });
        }

        const snapshot = expected.commit.value;
        const split = yield* subtreeSplit(root, entry.repo);

        return sameRelease && String.startsWith(snapshot)(split)
          ? Option.none<Drift>()
          : Option.some<Drift>({ name: entry.name, pinned, vendored: `${label} at ${split}` });
      }),
    { concurrency: 1 },
  );

  return Array.getSomes(compared);
});

// A backticked path that ends in `/`, such as `.agents/skills/effect-program-design/`.
const namedFolder = /`(?<folder>[\w.@-][\w.@/-]*)\/`/g;

// A folder copied from another repository holds an `UPSTREAM.md`, or an `UPSTREAM.md` names it by its path from the
// repository root. Each must carry its upstream's `LICENSE`. Answers the folders that do not, sorted.
export const findUnlicensedCopies = Effect.fn("VendoredRepos.findUnlicensedCopies")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const listed = yield* runGit(root, ["ls-files", "-z", "--", "*UPSTREAM.md"]);

  const records = Array.filter(
    String.split("\0")(listed),
    (file) => !String.isEmpty(file) && !String.startsWith("repos/")(file),
  );

  const named = yield* Effect.forEach(
    records,
    (record) =>
      Effect.map(fs.readFileString(path.join(root, record)), (text) =>
        Array.getSomes(
          Array.map(Array.fromIterable(String.matchAll(namedFolder)(text)), (match) =>
            Option.fromNullishOr(match.groups?.folder),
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

  const folders = yield* Effect.filter(candidates, (folder: string) => isFolder(folder));

  const unlicensed = yield* Effect.filter(folders, (folder: string) =>
    Effect.map(fs.exists(path.join(root, folder, "LICENSE")), (exists) => !exists),
  );

  return Array.sort(unlicensed, Order.String);
});
