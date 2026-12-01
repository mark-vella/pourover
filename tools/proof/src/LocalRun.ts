import * as Array from "effect/Array";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as HashMap from "effect/HashMap";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { type FileTimingRecord, FileTimingsJson, outputKey } from "./FileTiming.ts";
import { gitLine, repositoryLocalEnvironment, runGit } from "./Git.ts";
import { type HeavyRunLock, type LockTimings, holdHeavyRunLock } from "./HeavyRunLock.ts";
import { interruptedStage } from "./messages.ts";
import { refreshView } from "./PlanReport.ts";
import { stopTree } from "./processes.ts";
import { type Level, fileGuards } from "./ProofPlan.ts";
import { ProofPostgres } from "./ProofPostgres.ts";
import { type FileResult, type Receipt, ReceiptJson, type SuiteResult, receiptDirectory } from "./Receipt.ts";
import { keyOf, keyRule } from "./ReceiptKey.ts";
import { RunEntry, type RunMetadata, type RunRecord, blobsAt, pathsToGuard, writeRecord } from "./RunRecord.ts";

// A suite is a command that must exit 0. For a Vitest run (report "vitest") the runner also appends its JSON reporter
// and reads each file's outcome and time, and HookTimingReporter, whose file says where each file's time went. With
// workers it also passes --maxWorkers and records that width on the suite's result. On Ctrl-C it gets SIGTERM, and
// SIGKILL once stopWithin has passed.
export type Suite = {
  readonly name: string;
  readonly level: Level;
  readonly runtime: "node" | "workerd";
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly report: "vitest" | "exit";
  readonly workers?: number;
  readonly stopWithin: Duration.Duration;
  readonly requires: ReadonlyArray<string>;
  readonly setup: string;
};

const pnpmScript = (workspace: string, script: string, args: ReadonlyArray<string> = []) => [
  "--filter",
  workspace,
  "run",
  script,
  ...args,
];

export const stopWithin = Duration.seconds(30);

// How many test:local files run at a time. They mostly wait on Domain's timers, and the slowest start first
// (longestFirst in apps/infra/vitest.config.ts).
const localWorkers = 2;

// Cheapest first. `pnpm check` runs every package's unit tests on this commit, as CI did before the gate moved here,
// with --force so Turbo replays no cached pass: a receipt says the commit passed, and a test can read a file its task
// does not hash. The Postgres suites take seconds and fail at once on a missing server.
export const localSuites: ReadonlyArray<Suite> = [
  {
    name: "pnpm check",
    level: "check",
    runtime: "node",
    command: "pnpm",
    args: ["check", "--force"],
    report: "exit",
    stopWithin,
    requires: [],
    setup: "",
  },
  {
    name: "@pourover/backend test:postgres",
    level: "postgres",
    runtime: "node",
    command: "pnpm",
    args: pnpmScript("@pourover/backend", "test:postgres"),
    report: "vitest",
    stopWithin,
    requires: ["POUROVER_TEST_POSTGRES_URL"],
    setup: "The run starts Postgres in Docker for it unless the variable is set (docs/guides/local-gate.md).",
  },
  {
    name: "@pourover/infra test:grants-local",
    level: "grants",
    runtime: "node",
    command: "pnpm",
    args: pnpmScript("@pourover/infra", "test:grants-local"),
    report: "vitest",
    stopWithin,
    requires: ["AUTH_GRANTS_LOCAL_ADMIN_URL"],
    setup: "The run starts Postgres in Docker for it unless the variable is set (docs/guides/local-gate.md).",
  },
  {
    name: "@pourover/infra test:local",
    level: "local",
    runtime: "workerd",
    command: "pnpm",
    args: pnpmScript("@pourover/infra", "test:local"),
    report: "vitest",
    workers: localWorkers,
    stopWithin,
    requires: [],
    setup: "",
  },
];

// What git status prints, and the index entries it does not compare, such as "skip-worktree <path>".
const TreeChanges = { entries: Schema.String, hidden: Schema.Array(Schema.String) };

export class DirtyTree extends Schema.TaggedError<DirtyTree, { readonly brand: unique symbol }>()("DirtyTree", {
  root: Schema.String,
  ...TreeChanges,
}) {}

export class HeadUnlogged extends Schema.TaggedError<HeadUnlogged, { readonly brand: unique symbol }>()(
  "HeadUnlogged",
  { root: Schema.String },
) {}

export class SuiteCannotRun extends Schema.TaggedError<SuiteCannotRun, { readonly brand: unique symbol }>()(
  "SuiteCannotRun",
  {
    suite: Schema.String,
    missing: Schema.Array(Schema.String),
    setup: Schema.String,
  },
) {}

export class SuiteFailed extends Schema.TaggedError<SuiteFailed, { readonly brand: unique symbol }>()("SuiteFailed", {
  suite: Schema.String,
  reason: Schema.String,
}) {}

// reflogAdded are the entries HEAD's reflog gained during the run, newest first. newestGone is the entry that was newest
// when the run began, when the reflog no longer holds it.
export class TreeMoved extends Schema.TaggedError<TreeMoved, { readonly brand: unique symbol }>()("TreeMoved", {
  root: Schema.String,
  commit: Schema.String,
  ...TreeChanges,
  reflogAdded: Schema.Array(Schema.String),
  newestGone: Schema.Option(Schema.String),
}) {}

const VitestReport = Schema.Struct({
  success: Schema.Boolean,
  testResults: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      status: Schema.String,
      message: Schema.optional(Schema.String),
      startTime: Schema.Finite,
      endTime: Schema.Finite,
      assertionResults: Schema.Array(
        Schema.Struct({
          title: Schema.String,
          fullName: Schema.String,
          status: RunEntry.fields.status,
          duration: Schema.Finite.pipe(Schema.NullOr, Schema.optional),
        }),
      ),
    }),
  ),
});

type VitestReport = typeof VitestReport.Type;

const decodeReport = Schema.decodeUnknownEffect(Schema.fromJsonString(VitestReport));

const decodeTimings = Schema.decodeUnknownEffect(FileTimingsJson);

const encodeReceipt = Schema.encodeEffect(ReceiptJson);

// An index entry git is told not to compare with the working copy, so git status never shows its edit: a lowercase
// tag is assume-unchanged, and S is skip-worktree, which a sparse checkout sets on every file it leaves out.
const hiddenEntry = (entry: string) => {
  const tag = String.slice(0, 1)(entry);
  const file = String.slice(2)(entry);

  if (tag === "S" || tag === "s") {
    return Option.some(`skip-worktree ${file}`);
  }

  return String.toUpperCase(tag) === tag ? Option.none() : Option.some(`assume-unchanged ${file}`);
};

// Every way the working copy can differ from HEAD that git reports: what status shows, with no fsmonitor answer and
// no submodule left out, and the index entries status does not compare. Empty when the suites will run HEAD's files,
// but for the limits docs/guides/local-gate.md section 6 lists.
export const changesFromHead = Effect.fnUntraced(function* (root: string) {
  const status = yield* gitLine({
    root,
    args: ["-c", "core.fsmonitor=false", "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"],
  });

  const index = yield* runGit({ root, args: ["ls-files", "-v", "-z"] });

  const hidden = Function.pipe(
    String.split("\0")(index),
    Array.filter((entry) => entry !== ""),
    Array.map(hiddenEntry),
    Array.getSomes,
  );

  return { entries: status, hidden };
});

export const isUnchanged = ({
  entries,
  hidden,
}: {
  readonly entries: string;
  readonly hidden: ReadonlyArray<string>;
}) => entries === "" && !Array.isReadonlyArrayNonEmpty(hidden);

const cleanTree = Effect.fnUntraced(function* (root: string) {
  const changes = yield* changesFromHead(root);

  return yield* isUnchanged(changes) ? Effect.void : Effect.fail(DirtyTree.make({ root, ...changes }));
});

// HEAD's reflog, newest first. A checkout, switch, reset or stash adds an entry, so a switch away and back during the
// run shows here though HEAD and the tree end where they began. Where HEAD has no reflog, git log -g reads the
// branch's instead, which a checkout does not touch, so the run refuses to start.
const headReflog = Effect.fnUntraced(function* (root: string) {
  yield* runGit({ root, args: ["reflog", "exists", "HEAD"] }).pipe(
    Effect.catchTag("GitCommandFailed", (error) =>
      Effect.fail(error.exitCode === 1 ? HeadUnlogged.make({ root }) : error),
    ),
  );

  const reflog = yield* runGit({
    root,
    args: ["log", "--walk-reflogs", "--date=iso-strict", "--format=%gd %H %gs", "HEAD"],
  });

  return Array.filter(String.split("\n")(reflog), (line) => line !== "");
});

// A git gc or git reflog expire, in any worktree of the clone, prunes old entries, so the run looks only at what is new.
// Walked oldest first, each entry of the end's read uses up an alike one of the start's; the rest were added. Two entries
// made in the same second can read alike, so they are counted, not compared.
const reflogChange = (before: ReadonlyArray<string>, after: ReadonlyArray<string>) => {
  const counts = Array.reduce(before, HashMap.empty<string, number>(), (tally, line) =>
    HashMap.set(tally, line, Option.getOrElse(HashMap.get(tally, line), () => 0) + 1),
  );

  const [, unmatched] = Array.mapAccum(Array.reverse(after), counts, (left, line) => {
    const count = Option.getOrElse(HashMap.get(left, line), () => 0);

    return count > 0
      ? ([HashMap.set(left, line, count - 1), Option.none()] as const)
      : ([left, Option.some(line)] as const);
  });

  return {
    reflogAdded: Array.reverse(Array.getSomes(unmatched)),
    // Pruning that took the newest entry could have taken entries made after it too, so the run cannot see past it.
    newestGone: Option.filter(Array.head(before), (line) => !Array.contains(after, line)),
  };
};

const missingConfig = (suite: Suite) =>
  Effect.filter(suite.requires, (name) => Config.String(name).pipe(Config.option, Effect.map(Option.isNone)));

// A stage of this run's own, so two runs never share a container name.
export const stageOf = Effect.fnUntraced(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const user = yield* Config.String("USER").pipe(Config.withDefault("unknown"));
  const id = yield* random.uuidV4();
  const safe = Function.pipe(String.toLowerCase(user), String.replaceAll(/[^a-z0-9_-]+/g, "-"));
  const run = Function.pipe(id, String.replaceAll("-", ""), String.slice(0, 8));

  return `test_${safe}_${run}`;
});

const failures = (report: VitestReport) =>
  Array.flatMap(report.testResults, (file) =>
    Array.appendAll(
      file.status === "passed"
        ? []
        : [`${file.name}: ${file.status}${file.message === undefined ? "" : ` (${file.message})`}`],
      Function.pipe(
        file.assertionResults,
        Array.filter((test) => test.status !== "passed"),
        Array.map((test) => `${test.fullName}: ${test.status}`),
      ),
    ),
  );

const readReport = Effect.fnUntraced(function* (suite: Suite, outputFile: string, exitCode: number) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(outputFile).pipe(Effect.option);

  if (Option.isNone(text)) {
    return yield* SuiteFailed.make({ suite: suite.name, reason: `exit ${exitCode}, and it wrote no results` });
  }

  const report = yield* decodeReport(text.value).pipe(
    Effect.mapError(() => SuiteFailed.make({ suite: suite.name, reason: "its results did not decode" })),
  );

  const failed = failures(report);

  if (exitCode !== 0 || !report.success || Array.isReadonlyArrayNonEmpty(failed)) {
    return yield* SuiteFailed.make({
      suite: suite.name,
      reason: `exit ${exitCode}; not passed:\n  ${Array.join(Array.take(failed, 20), "\n  ")}`,
    });
  }

  if (!Array.isReadonlyArrayNonEmpty(report.testResults)) {
    return yield* SuiteFailed.make({ suite: suite.name, reason: "no test file produced a result" });
  }

  return report;
});

// The timings are telemetry, not proof: a file that is missing or does not decode leaves them out of the record, with a
// line that names the cause, and fails nothing.
const readTimings = Effect.fnUntraced(function* (root: string, suite: Suite, timingsFile: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const timings = yield* fs.readFileString(timingsFile).pipe(
    Effect.flatMap(decodeTimings),
    Effect.map(Array.map((timing): FileTimingRecord => ({ ...timing, file: path.relative(root, timing.file) }))),
    Effect.tapError((error) =>
      Console.error(`proof: ${suite.name} left no readable hook timings (${error.message}); the record omits them`),
    ),
    Effect.option,
  );

  return Option.getOrElse(timings, () => []);
});

const runSuite = Effect.fn("Proof.runSuite")(function* ({
  root,
  suite,
  stage,
  outputFile,
  timingsFile,
  lock,
  env,
}: {
  readonly root: string;
  readonly suite: Suite;
  readonly stage: string;
  readonly outputFile: string;
  readonly timingsFile: string;
  readonly lock: HeavyRunLock;
  // Variables the run supplies itself, such as the URLs of the Postgres it started.
  readonly env: Record.ReadonlyRecord<string, string>;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  const started = yield* DateTime.now;

  yield* Console.error(`proof: ${suite.name} (stage ${stage})`);

  const timingReporter = yield* path.fromFileUrl(new URL("HookTimingReporter.ts", import.meta.url));

  const reporter =
    suite.report === "vitest"
      ? [
          "--reporter=default",
          "--reporter=json",
          `--outputFile.json=${outputFile}`,
          `--reporter=${timingReporter}`,
          `--outputFile.${outputKey}=${timingsFile}`,
        ]
      : [];

  const width = suite.workers === undefined ? {} : { workers: suite.workers };
  const widthArgs = suite.workers === undefined ? [] : [`--maxWorkers=${suite.workers}`];

  // The spawner starts the suite in its own process group. On Ctrl-C, SIGTERM or SIGHUP, stopTree signals every process
  // below it, and the spawner its group, each with SIGKILL after stopWithin, so nothing it started outlives the run.
  const command = ChildProcess.make(suite.command, [...suite.args, ...widthArgs, ...reporter], {
    cwd: root,
    env: {
      ...env,
      ...repositoryLocalEnvironment,
      CI: "1",
      ALCHEMY_TEST_STAGE: stage,
      NO_DESTROY: undefined,
      // Vitest lets this override --maxWorkers, which would then run at a width other than the one recorded.
      VITEST_MAX_WORKERS: undefined,
    },
    extendEnv: true,
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
    forceKillAfter: suite.stopWithin,
  });

  const exitCode = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(command);

      yield* lock.running({ group: Option.some(handle.pid) });

      const code = yield* handle.exitCode.pipe(
        Effect.onInterrupt(() => stopTree({ leader: handle.pid, stopWithin: suite.stopWithin })),
      );

      yield* lock.running({ group: Option.none() });

      return code;
    }),
  );

  const finished = yield* DateTime.now;

  const passed = Console.error(
    `proof: ${suite.name} passed in ${Duration.format(DateTime.distance(started, finished))}`,
  );

  const metadata = (judgedBy: RunMetadata["judgedBy"]): RunMetadata => ({
    level: suite.level,
    suite: suite.name,
    on: { kind: "local", runtime: suite.runtime },
    judgedBy,
    startedAt: started,
    finishedAt: finished,
  });

  if (suite.report === "exit") {
    if (exitCode !== 0) {
      return yield* SuiteFailed.make({ suite: suite.name, reason: `exit ${exitCode}` });
    }

    yield* passed;

    return {
      result: { name: suite.name, files: [] } satisfies SuiteResult,
      run: metadata("exit code"),
      entries: [],
      fileTimings: [],
    };
  }

  const report = yield* readReport(suite, outputFile, exitCode);
  const fileTimings = yield* readTimings(root, suite, timingsFile);

  const files = Array.map(report.testResults, (file) => ({
    file: path.relative(root, file.name),
    durationMs: file.endTime - file.startTime,
    tests: file.assertionResults.length,
  }));

  const entries = Array.flatMap(report.testResults, (file) =>
    Array.map(file.assertionResults, (test): RunEntry => ({
      level: suite.level,
      file: path.relative(root, file.name),
      title: test.title,
      fullName: test.fullName,
      status: test.status,
      durationMs: test.duration ?? null,
    })),
  );

  yield* passed;

  return {
    result: { name: suite.name, files, ...width } satisfies SuiteResult,
    run: metadata("test results"),
    entries,
    fileTimings,
  };
});

// The one writer of a run record, for a run that passed: the record, the records it supersedes removed, and the view
// that lists them. Each guarded file's blob id is read at the run's commit.
const recordRun = Effect.fnUntraced(function* (
  root: string,
  receipt: Receipt,
  runs: ReadonlyArray<RunMetadata>,
  entries: ReadonlyArray<RunEntry>,
  fileTimings: ReadonlyArray<FileTimingRecord>,
) {
  if (!Array.isReadonlyArrayNonEmpty(runs)) {
    return Option.none();
  }

  const paths = pathsToGuard({ guarded: Record.keys(fileGuards), entries });
  const guards = yield* blobsAt({ root, commit: receipt.commit, paths });

  const untimed: RunRecord = {
    commit: receipt.commit,
    dirty: false,
    startedAt: receipt.startedAt,
    finishedAt: receipt.finishedAt,
    runs,
    entries,
    guards,
    outcome: "passed",
  };

  // A run whose suites left no timings writes no key, as a record from before the runner kept them has none.
  const record: RunRecord = Array.isReadonlyArrayNonEmpty(fileTimings) ? { ...untimed, fileTimings } : untimed;

  const written = yield* writeRecord({ root, record });
  const view = yield* refreshView({ root });

  return Option.some({ ...written, view });
});

// A file's whole time when its timings were read: its import, its beforeAll, its tests and its afterAll. Otherwise the
// JSON reporter's span, which holds only its tests, so a file that spends its time deploying a stack ranks low.
const wholeMs = (result: FileResult, timing: Option.Option<FileTimingRecord>) =>
  Option.match(timing, {
    onNone: () => result.durationMs,
    onSome: ({ collectMs, startTs, endTs }) => collectMs + (endTs - startTs),
  });

const byDuration = Order.mapInput(Order.flip(Order.Number), ({ ms }: { readonly ms: number }) => ms);

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

// Where a slow file's time went, when its timings were read: beforeAll is mostly a stack's deploy on local workerd.
const timingNote = (timing: Option.Option<FileTimingRecord>) =>
  Option.match(timing, {
    onNone: () => "",
    onSome: ({ beforeAllMs, testMs }) => `  (beforeAll ${seconds(beforeAllMs)}, tests ${seconds(testMs)})`,
  });

// The one writer of a receipt: it runs only after every suite passed on a clean tree that did not move.
const writeReceipt = Effect.fnUntraced(function* (root: string, receipt: Receipt) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* receiptDirectory({ root });
  const file = path.join(directory, `${receipt.key}.json`);
  const partial = path.join(directory, `${receipt.key}.${receipt.stage}.partial`);
  const text = yield* encodeReceipt(receipt);

  yield* fs.makeDirectory(directory, { recursive: true });
  yield* fs.writeFileString(partial, `${text}\n`);
  yield* fs.rename(partial, file);

  return file;
});

export const runLocal = Effect.fn("Proof.runLocal")(function* ({
  root,
  suites,
  lockFile,
  timings,
  record,
}: {
  readonly root: string;
  readonly suites: ReadonlyArray<Suite>;
  readonly lockFile: string;
  readonly timings: LockTimings;
  readonly record: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  // Before the wait for the lock, which is part of the run.
  const reflog = yield* headReflog(root);

  yield* cleanTree(root);

  const commit = yield* gitLine({ root, args: ["rev-parse", "HEAD"] });
  const key = yield* keyOf({ root, commit });

  const postgres = yield* ProofPostgres;

  // A variable the developer set wins. The run starts Postgres for the ones left that it can answer.
  const missing = yield* Effect.forEach(
    suites,
    (suite) => Effect.map(missingConfig(suite), (names) => ({ suite, names })),
    { concurrency: 1 },
  );

  for (const { suite, names } of missing) {
    const unanswered = Array.filter(names, (name) => !Array.contains(postgres.variables, name));

    if (Array.isReadonlyArrayNonEmpty(unanswered)) {
      return yield* SuiteCannotRun.make({ suite: suite.name, missing: unanswered, setup: suite.setup });
    }
  }

  const toStart = Array.dedupe(Array.flatMap(missing, ({ names }) => names));

  const required = Array.flatMap(suites, (suite) => suite.requires);

  const given = Array.dedupe(Array.difference(required, toStart));

  // Before the lock, so a machine without Docker stops at once.
  yield* Array.isReadonlyArrayNonEmpty(toStart) ? postgres.check : Effect.void;

  const lock = yield* holdHeavyRunLock({ file: lockFile, root, commit, timings });

  const stage = yield* stageOf();
  const startedAt = yield* DateTime.now;
  const outputs = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-" });

  const env = yield* Array.isReadonlyArrayNonEmpty(toStart)
    ? postgres.start({ stage, variables: toStart }).pipe(
        Effect.tap(({ container, port, image }) =>
          Console.error(
            `proof: Postgres 18 for ${Array.join(toStart, " and ")}: container ${container} on 127.0.0.1:${port}, image ${image}, removed when the run ends`,
          ),
        ),
        Effect.map(({ urls }) => urls),
      )
    : Effect.succeed(Record.empty<string, string>());

  yield* Array.isReadonlyArrayNonEmpty(given)
    ? Console.error(`proof: ${Array.join(given, " and ")} as set in your environment`)
    : Effect.void;

  const ran = yield* Effect.forEach(
    suites,
    (suite, index) =>
      runSuite({
        root,
        suite,
        stage,
        outputFile: path.join(outputs, `${index}.json`),
        timingsFile: path.join(outputs, `${index}.timings.json`),
        lock,
        env,
      }),
    { concurrency: 1 },
  ).pipe(Effect.onInterrupt(() => Console.error(interruptedStage(stage))));

  const results = Array.map(ran, (suite) => suite.result);

  const finalCommit = yield* gitLine({ root, args: ["rev-parse", "HEAD"] });
  const changes = yield* changesFromHead(root);
  // A reflog removed during the run holds no entry, so the newest one is gone.
  const finalReflog = yield* headReflog(root).pipe(Effect.catchTag("HeadUnlogged", () => Effect.succeed([])));
  const { reflogAdded, newestGone } = reflogChange(reflog, finalReflog);
  const reflogMoved = Array.isReadonlyArrayNonEmpty(reflogAdded) || Option.isSome(newestGone);

  if (finalCommit !== commit || !isUnchanged(changes) || reflogMoved) {
    return yield* TreeMoved.make({ root, commit, ...changes, reflogAdded, newestGone });
  }

  const finishedAt = yield* DateTime.now;

  const receipt = {
    level: "local",
    outcome: "passed",
    keyRule,
    key,
    commit,
    stage,
    startedAt,
    finishedAt,
    suites: results,
  } satisfies Receipt;

  const file = yield* writeReceipt(root, receipt);

  const recorded = yield* record
    ? recordRun(
        root,
        receipt,
        Array.map(ran, (suite) => suite.run),
        Array.flatMap(ran, (suite) => suite.entries),
        Array.flatMap(ran, (suite) => suite.fileTimings),
      )
    : Effect.succeedNone;

  const slowest = Function.pipe(
    Array.flatMap(ran, (suite) =>
      Array.map(suite.result.files, (result) => {
        const timing = Array.findFirst(suite.fileTimings, (found) => found.file === result.file);

        return { result, timing, ms: wholeMs(result, timing) };
      }),
    ),
    Array.sort(byDuration),
    Array.take(5),
    Array.map(({ result, timing, ms }) => `  ${seconds(ms)}  ${result.file}${timingNote(timing)}`),
  );

  yield* Console.error(
    Array.join(
      [
        `proof: every suite passed in ${Duration.format(DateTime.distance(startedAt, finishedAt))}.`,
        "proof: slowest files:",
        ...slowest,
        `proof: receipt ${file}`,
        ...Option.match(recorded, {
          onNone: () => [],
          onSome: ({ file: recordFile, view }) => [
            `proof: run record ${recordFile} and ${view} written; commit them in their own commit, which keeps this receipt`,
          ],
        }),
      ],
      "\n",
    ),
  );

  return receipt;
});
