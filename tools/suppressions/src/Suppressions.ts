import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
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
import { parseSync } from "oxc-parser";

import { directiveOf } from "@pourover/oxlint-plugins/directives";

/** Suppression directive category tracked by the budget. */
export type Kind = "oxlint-disable" | "@ts-expect-error" | "@effect-diagnostics";

/** List of directive kinds the budget counts; `eslint-disable*` maps to `oxlint-disable` and `@ts-ignore`/`@ts-nocheck` map to `@ts-expect-error`. */
export const kinds: ReadonlyArray<Kind> = ["oxlint-disable", "@ts-expect-error", "@effect-diagnostics"];

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** Per-kind count of suppression directives for one workspace or total. */
export type Tally = typeof Tally.Type;

/** Schema for a per-kind suppression directive tally. */
export const Tally = Schema.Struct({
  "oxlint-disable": Count,
  "@ts-expect-error": Count,
  "@effect-diagnostics": Count,
});

/** Map of workspace keys to committed suppression directive tallies. */
export type Budget = typeof Budget.Type;

/** Schema for the committed suppression budget keyed by workspace path or `.` for root. */
export const Budget = Schema.Record(Schema.String, Tally);

const none: Tally = { "oxlint-disable": 0, "@ts-expect-error": 0, "@effect-diagnostics": 0 };

/** Computes one verdict message per workspace and kind whose count differs from its committed budget. */
export const verdicts = (input: { readonly counts: Counts; readonly budget: Budget }) => {
  const workspaces = Function.pipe(
    Record.keys(input.counts),
    Array.appendAll(Record.keys(input.budget)),
    Array.dedupe,
    Array.sort(String.Order),
  );

  return Array.flatMap(workspaces, (workspace) => {
    const counted = Option.getOrElse(Record.get(input.counts, workspace), () => none);
    const allowed = Option.getOrElse(Record.get(input.budget, workspace), () => none);

    return Function.pipe(
      kinds,
      Array.map((kind) => {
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
      Array.getSomes,
    );
  });
};

const kindOf = (name: string): Kind => {
  if (String.startsWith(name, "@ts-")) {
    return "@ts-expect-error";
  }

  return String.startsWith(name, "@effect-diagnostics") ? "@effect-diagnostics" : "oxlint-disable";
};

const SOURCE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/u;

// Vendored code keeps upstream's directives; neither is Pourover's to lower.
const VENDORED = ["repos/", "tools/oxlint/anti-slop/"];

const isCounted = (file: string): boolean =>
  SOURCE.test(file) && !Array.some(VENDORED, (prefix) => String.startsWith(file, prefix));

const workspaceOf = (file: string): string =>
  Function.pipe(
    file,
    String.match(/^(?:apps|packages\/ui|packages|tools)\/[^/]+(?=\/)/u),
    Option.flatMap(Array.head),
    Option.getOrElse(() => "."),
  );

class SuppressionFilesUnavailable extends Schema.TaggedError<
  SuppressionFilesUnavailable,
  { readonly brand: unique symbol }
>()("SuppressionFilesUnavailable", { root: Schema.String, exitCode: Schema.Int, stderr: Schema.String }) {
  override get message() {
    return `git ls-files in ${this.root} exited ${this.exitCode}: ${String.trim(this.stderr)}. Run inside a Git checkout and try again.`;
  }
}

class SourceUnparsable extends Schema.TaggedError<SourceUnparsable, { readonly brand: unique symbol }>()(
  "SourceUnparsable",
  { file: Schema.String, reason: Schema.String },
) {
  override get message() {
    return `Could not parse ${this.file} to count directives: ${this.reason}. Fix the syntax error and try again.`;
  }
}

/** Environment overrides clearing Git hook variables that would redirect `git ls-files` to another repository. */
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
const listFiles = Effect.fn("Suppressions.listFiles")(function* (input: { readonly root: string }) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const command = ChildProcess.make("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: input.root,
    env: { ...repositoryLocalEnvironment, GIT_CEILING_DIRECTORIES: path.dirname(input.root) },
    extendEnv: true,
  });

  const [stdout] = yield* spawner.spawn(command).pipe(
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
      ([, stderr, exitCode]) => SuppressionFilesUnavailable.make({ root: input.root, exitCode, stderr }),
    ),
  );

  const listed = Function.pipe(stdout, String.split("\0"), Array.filter(isCounted), Array.dedupe);

  // A tracked file the working tree has lost, as after `rm` without `git rm`, holds no directive. Any other failure to
  // stat a file fails the count, which would otherwise come out low.
  const present = yield* Effect.filter(listed, (file) =>
    fs.stat(path.join(input.root, file)).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(false)),
    ),
  );

  return Array.sort(present, Order.String);
});

/** Extracts suppression directive kinds from comments in one source file using `oxc-parser`. */
export const directivesIn = Effect.fn("Suppressions.directivesIn")(function* (input: {
  readonly file: string;
  readonly source: string;
}) {
  const parsed = yield* Effect.sync(() => parseSync(input.file, input.source)).pipe(
    Effect.filterOrFail(
      (result) => Array.isReadonlyArrayEmpty(result.errors),
      (result) =>
        SourceUnparsable.make({
          file: input.file,
          reason: Function.pipe(
            Array.head(result.errors),
            Option.map((error) => error.message),
            Option.getOrElse(() => "parse error"),
          ),
        }),
    ),
  );

  return Function.pipe(
    parsed.comments,
    Array.map((comment) =>
      Function.pipe(
        Option.fromNullishOr(directiveOf(comment)),
        Option.map((directive) => kindOf(directive.name)),
      ),
    ),
    Array.getSomes,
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

/** Map of workspace keys to observed suppression directive tallies. */
export type Counts = Readonly<globalThis.Record<string, Tally>>;

/** Counts suppression directives across all non-ignored source files under `root`, grouped by workspace. */
export const count = Effect.fn("Suppressions.count")(function* (input: { readonly root: string }) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files = yield* listFiles({ root: input.root });

  const found = yield* Effect.forEach(
    files,
    (file) =>
      fs.readFileString(path.join(input.root, file)).pipe(
        Effect.flatMap((source) => directivesIn({ file, source })),
        Effect.map((directives) => Array.map(directives, (kind) => ({ workspace: workspaceOf(file), kind }))),
      ),
    { concurrency: 1 },
  );

  const byWorkspace = Function.pipe(
    found,
    Array.flatten,
    Array.groupBy((entry) => entry.workspace),
  );

  return Record.map(byWorkspace, (entries): Tally => tally(Array.map(entries, (entry) => entry.kind))) satisfies Counts;
});

/** Sums per-workspace directive counts into one repository-wide tally. */
export const totals = (counts: Counts): Tally => {
  const tallies = Record.values(counts);
  const sum = (kind: Kind) => Array.reduce(tallies, 0, (total, each) => total + each[kind]);

  return {
    "oxlint-disable": sum("oxlint-disable"),
    "@ts-expect-error": sum("@ts-expect-error"),
    "@effect-diagnostics": sum("@effect-diagnostics"),
  };
};
