import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";
import { parseSync } from "oxc-parser";

import { directiveOf } from "@pourover/oxlint-plugins/directives";

// The kinds the budget counts. `eslint-disable*` counts as `oxlint-disable`, and `@ts-ignore` and `@ts-nocheck`, which
// lint rejects, as `@ts-expect-error`.
export const kinds = ["oxlint-disable", "@ts-expect-error", "@effect-diagnostics"] as const;

export type Kind = (typeof kinds)[number];

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const Tally = Schema.Struct({
  "oxlint-disable": Count,
  "@ts-expect-error": Count,
  "@effect-diagnostics": Count,
});

export type Tally = typeof Tally.Type;

// The committed number of each kind for every workspace that holds a directive, keyed as `workspaceOf` names it. Kept
// per workspace so that removing a workspace (the README's "Keep or cut") removes that workspace's line.
export const Budget = Schema.Record(Schema.String, Tally);

export type Budget = typeof Budget.Type;

const none: Tally = { "oxlint-disable": 0, "@ts-expect-error": 0, "@effect-diagnostics": 0 };

// One message for each workspace and kind whose count is not its budget. A rise fails, and so does a fall, so the
// number is lowered in the change that removes a directive and cannot rise back later.
export const verdicts = ({ counts, budget }: { readonly counts: Counts; readonly budget: Budget }) => {
  const workspaces = Array.sort(String.Order)(Array.dedupe(Array.appendAll(Record.keys(counts), Record.keys(budget))));

  return Array.flatMap(workspaces, (workspace) => {
    const counted = Option.getOrElse(Record.get(counts, workspace), () => none);
    const allowed = Option.getOrElse(Record.get(budget, workspace), () => none);

    return Array.getSomes(
      Array.map(kinds, (kind) => {
        const now = counted[kind];
        const cap = allowed[kind];

        if (now > cap) {
          return Option.some(
            `${workspace}: ${now} ${kind} directives, ${now - cap} more than the ${cap} tools/suppressions/budget.json allows. Fix the finding in its rule's own terms rather than suppress it.`,
          );
        }

        return now < cap
          ? Option.some(
              `${workspace}: ${now} ${kind} directives, ${cap - now} fewer than the ${cap} tools/suppressions/budget.json allows. Lower its "${kind}" there to ${now}, so the count cannot rise back.`,
            )
          : Option.none();
      }),
    );
  });
};

const kindOf = (name: string): Kind => {
  if (String.startsWith("@ts-")(name)) {
    return "@ts-expect-error";
  }

  return String.startsWith("@effect-diagnostics")(name) ? "@effect-diagnostics" : "oxlint-disable";
};

const SOURCE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/u;

// Vendored code keeps upstream's directives; neither is Pourover's to lower.
const VENDORED = ["repos/", "tools/oxlint/anti-slop/"];

const isCounted = (file: string): boolean =>
  SOURCE.test(file) && !Array.some(VENDORED, (prefix) => String.startsWith(prefix)(file));

// The workspace a file belongs to, such as `apps/backend` or `packages/ui/www`, or `.` for the root.
const workspaceOf = (file: string): string =>
  Option.getOrElse(
    Option.flatMap(String.match(/^(?:apps|packages\/ui|packages|tools)\/[^/]+(?=\/)/u)(file), Array.head),
    () => ".",
  );

class SuppressionFilesUnavailable extends Schema.TaggedError<
  SuppressionFilesUnavailable,
  { readonly brand: unique symbol }
>()("SuppressionFilesUnavailable", { root: Schema.String, exitCode: Schema.Int, stderr: Schema.String }) {
  override get message() {
    return `git ls-files in ${this.root} exited ${this.exitCode}: ${String.trim(this.stderr)}`;
  }
}

class SourceUnparsable extends Schema.TaggedError<SourceUnparsable, { readonly brand: unique symbol }>()(
  "SourceUnparsable",
  { file: Schema.String, reason: Schema.String },
) {
  override get message() {
    return `${this.file} does not parse, so its directives cannot be counted: ${this.reason}`;
  }
}

// A git hook in a linked worktree exports GIT_DIR and friends, which would send the call to another repository
// (copied from repositoryLocalEnvironment in tools/proof/src/Git.ts).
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

// Every file git does not ignore: tracked, and untracked outside `.gitignore`, so a new file counts before `git add`.
const listFiles = Effect.fn("Suppressions.listFiles")(function* ({ root }: { readonly root: string }) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const command = ChildProcess.make("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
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
    return yield* SuppressionFilesUnavailable.make({ root, exitCode, stderr });
  }

  const listed = Array.dedupe(Array.filter(String.split("\0")(stdout), isCounted));

  // A tracked file the working tree has lost, as after `rm` without `git rm`, holds no directive. Any other failure to
  // stat a file fails the count, which would otherwise come out low.
  const present = yield* Effect.filter(listed, (file) =>
    fs.stat(path.join(root, file)).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(false)),
    ),
  );

  return Array.sort(present, Order.String);
});

// The directives one source holds, by kind, read from its comments as `pourover-directives/require-reason` reads them,
// so a directive spelled in a string or in prose does not count.
export const directivesIn = Effect.fn("Suppressions.directivesIn")(function* ({
  file,
  source,
}: {
  readonly file: string;
  readonly source: string;
}) {
  const parsed = yield* Effect.sync(() => parseSync(file, source));
  const [error] = parsed.errors;

  if (error !== undefined) {
    return yield* SourceUnparsable.make({ file, reason: error.message });
  }

  return Array.getSomes(
    Array.map(parsed.comments, (comment) =>
      Option.map(Option.fromNullishOr(directiveOf(comment)), ({ name }) => kindOf(name)),
    ),
  );
});

const tally = (found: ReadonlyArray<Kind>): Tally => {
  const of = (kind: Kind) => Array.length(Array.filter(found, (each) => each === kind));

  return {
    "oxlint-disable": of("oxlint-disable"),
    "@ts-expect-error": of("@ts-expect-error"),
    "@effect-diagnostics": of("@effect-diagnostics"),
  };
};

export type Counts = Readonly<globalThis.Record<string, Tally>>;

// The directives of every counted file under `root`, by workspace and kind. A workspace without one is left out.
export const count = Effect.fn("Suppressions.count")(function* ({ root }: { readonly root: string }) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files = yield* listFiles({ root });

  const found = yield* Effect.forEach(
    files,
    (file) =>
      Effect.flatMap(fs.readFileString(path.join(root, file)), (source) =>
        Effect.map(directivesIn({ file, source }), (directives) =>
          Array.map(directives, (kind) => ({ workspace: workspaceOf(file), kind })),
        ),
      ),
    { concurrency: 1 },
  );

  const byWorkspace = Array.groupBy(Array.flatten(found), ({ workspace }) => workspace);

  return Record.map(byWorkspace, (entries): Tally => tally(Array.map(entries, ({ kind }) => kind))) satisfies Counts;
});

export const totals = (counts: Counts): Tally => {
  const tallies = Record.values(counts);
  const sum = (kind: Kind) => Array.reduce(tallies, 0, (total, each) => total + each[kind]);

  return {
    "oxlint-disable": sum("oxlint-disable"),
    "@ts-expect-error": sum("@ts-expect-error"),
    "@effect-diagnostics": sum("@effect-diagnostics"),
  };
};
