import * as Array from "effect/Array";
import * as Function from "effect/Function";
import * as Number from "effect/Number";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";

// Where one test file's time went, in milliseconds: its import (collectMs), its beforeAll hooks, its tests and its
// afterAll hooks. startTs and endTs are wall-clock times in ms since the epoch. The reporter writes the file as Vitest
// names it, an absolute path; a run record holds it relative to the repository, as its entries do (RunEntry.file).
export const FileTimingRecord = Schema.Struct({
  file: Schema.String,
  startTs: Schema.Finite,
  endTs: Schema.Finite,
  collectMs: Schema.Finite,
  beforeAllMs: Schema.Finite,
  testMs: Schema.Finite,
  afterAllMs: Schema.Finite,
});

export type FileTimingRecord = typeof FileTimingRecord.Type;

// The key of Vitest's outputFile that names HookTimingReporter's file: `--outputFile.hookTimings=<file>`, as
// `--outputFile.json=<file>` names the JSON reporter's (getOutputFile, vitest/dist/chunks/index.1TqnEahn.js:3925-3929
// at 5.0.5). Here, not in the reporter, so the runner does not load vitest/node.
export const outputKey = "hookTimings";

// The file HookTimingReporter writes and runSuite reads (LocalRun.ts).
export const FileTimingsJson = FileTimingRecord.pipe(Schema.Array, Schema.fromJsonString);

// The parts of Vitest's runner task (RunnerTestFile, RunnerTestSuite and RunnerTestCase in vitest) the timings read.
// Each task's result holds its start, from Date.now in the worker, and its duration, from performance.now there
// (runSuite and runTest in vitest/dist/chunks/run.BPv-BBRv.js:4046-4051, :4119 and :3869-3873, :3989 at 5.0.5).
// Those are written in the worker as the task runs, so they are exact, where the onHookStart and onHookEnd events reach
// the reporter in batches throttled to 100 ms (sendTasksUpdateThrottled, :3820) and carry no time.
export type TimedTask = {
  readonly type: "test" | "suite";
  readonly result?: { readonly startTime?: number | undefined; readonly duration?: number | undefined } | undefined;
  readonly tasks?: ReadonlyArray<TimedTask> | undefined;
};

export type TimedFile = TimedTask & {
  readonly filepath: string;
  readonly collectDuration?: number | undefined;
};

type Span = { readonly start: number; readonly end: number };

type Split = { readonly beforeAllMs: number; readonly testMs: number; readonly afterAllMs: number };

const spanOf = (task: TimedTask): Option.Option<Span> => {
  const start = task.result?.startTime;
  const duration = task.result?.duration;

  return start === undefined || duration === undefined ? Option.none() : Option.some({ start, end: start + duration });
};

const none: Split = { beforeAllMs: 0, testMs: 0, afterAllMs: 0 };

const add = (left: Split, right: Split): Split => ({
  beforeAllMs: left.beforeAllMs + right.beforeAllMs,
  testMs: left.testMs + right.testMs,
  afterAllMs: left.afterAllMs + right.afterAllMs,
});

// A test's time holds its beforeEach and afterEach hooks (runTest, run.BPv-BBRv.js:3854-3990). A suite's time before
// its first child starts is its beforeAll, and after its last child ends its afterAll, beforeAll cleanups and fixture
// teardown (runSuite, :4038-4122). A suite with no child that ran is charged wholly to its beforeAll, which is where
// a failed beforeAll leaves it. Tests that run concurrently are each counted, so testMs can pass the file's wall time.
const splitOf = (task: TimedTask, span: Span): Split => {
  if (task.type === "test") {
    return { ...none, testMs: span.end - span.start };
  }

  const children = Array.getSomes(
    Array.map(task.tasks ?? [], (child) => Option.map(spanOf(child), (found) => [child, found] as const)),
  );

  return Array.match(children, {
    onEmpty: () => ({ ...none, beforeAllMs: span.end - span.start }),
    onNonEmpty: (ranChildren) => {
      const first = Array.min(
        Array.map(ranChildren, ([, found]) => found.start),
        Order.Number,
      );

      const last = Array.max(
        Array.map(ranChildren, ([, found]) => found.end),
        Order.Number,
      );

      const own: Split = {
        beforeAllMs: Number.max(0, first - span.start),
        testMs: 0,
        afterAllMs: Number.max(0, span.end - last),
      };

      return Array.reduce(ranChildren, own, (total, [child, found]) => add(total, splitOf(child, found)));
    },
  });
};

export const fileTimingOf = (file: TimedFile): Option.Option<FileTimingRecord> =>
  Option.map(spanOf(file), (span) =>
    Function.pipe(splitOf(file, span), (split) => ({
      file: file.filepath,
      startTs: span.start,
      endTs: span.end,
      collectMs: file.collectDuration ?? 0,
      ...split,
    })),
  );
