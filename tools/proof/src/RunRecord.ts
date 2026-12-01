import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { FileTimingRecord } from "./FileTiming.ts";
import { runGit } from "./Git.ts";
import { Level } from "./ProofPlan.ts";

// The committed record of one run, in the shape of executor's evidence report (executor:e2e/report-model.ts:7-69,
// MIT): the runs, one entry for each test, and the outcome, plus the blob id of every guarded file at the run's
// commit, because a record here is compared with code weeks later, where executor compares with main at once.
// Error text, annotations and attachments are left out: error text can hold a secret, and the local log keeps it.

// Where a suite ran. A cloud run names the kind of account, never the account.
const RunHost = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("local"), runtime: Schema.Literals(["node", "workerd", "chromium"]) }),
  Schema.Struct({ kind: Schema.Literal("cloudflare"), account: Schema.Literal("owner") }),
]);

export const RunMetadata = Schema.Struct({
  level: Level,
  suite: Schema.String,
  on: RunHost,
  judgedBy: Schema.Literals(["exit code", "test results"]),
  startedAt: Schema.DateTimeUtcFromString,
  finishedAt: Schema.DateTimeUtcFromString,
});

export type RunMetadata = typeof RunMetadata.Type;

// Vitest's own statuses (assertionResults[].status in its JSON report).
export const RunEntry = Schema.Struct({
  level: Level,
  file: Schema.String,
  title: Schema.String,
  fullName: Schema.String,
  status: Schema.Literals(["passed", "failed", "skipped", "pending", "todo", "disabled"]),
  // Vitest leaves a test's duration out when it did not run; null keeps that, where 0 would claim a time.
  durationMs: Schema.NullOr(Schema.Finite),
});

export type RunEntry = typeof RunEntry.Type;

// A git object id: SHA-1, or SHA-256 in a repository that uses it.
const ObjectId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/));

export const RunRecord = Schema.Struct({
  commit: ObjectId,
  dirty: Schema.Boolean,
  startedAt: Schema.DateTimeUtcFromString,
  finishedAt: Schema.DateTimeUtcFromString,
  runs: Schema.NonEmptyArray(RunMetadata),
  entries: Schema.Array(RunEntry),
  guards: Schema.Record(Schema.String, ObjectId),
  outcome: Schema.Literals(["passed", "failed"]),
  // Where each Vitest file's time went (FileTiming.ts), with its file relative to the repository. Telemetry, not
  // proof: no check reads it. Optional, because a record written before the runner kept timings has none, and a
  // runner that could not read a suite's timings writes the record without them. An older reader drops the key, as
  // Schema ignores an unknown one, so no record needs rewriting. Contract it only if it ever becomes required, once
  // every committed record under docs/proof/runs holds it.
  fileTimings: FileTimingRecord.pipe(Schema.Array, Schema.optionalKey),
}).check(
  Schema.makeFilter(
    (record) =>
      Array.every(record.entries, (entry) => Array.some(record.runs, (run) => run.level === entry.level)) &&
      (record.outcome === "failed" || Array.every(record.entries, (entry) => entry.status === "passed")),
    { message: "Every entry belongs to a run of its level, and a passed record has only passed entries" },
  ),
);

export type RunRecord = typeof RunRecord.Type;

const RunRecordJson = Schema.fromJsonString(RunRecord, { space: 2 });

const decodeRecord = Schema.decodeUnknownEffect(RunRecordJson);

const encodeRecord = Schema.encodeEffect(RunRecordJson);

// Committed beside the plan's view. docs/ is outside the receipt key (ReceiptKey.ts), so committing a record keeps
// the commit's receipt.
export const recordsDirectory = "docs/proof/runs";

const partialSuffix = ".partial";

export type NamedRecord = { readonly name: string; readonly record: RunRecord };

const byStart = Order.mapInput(DateTime.Order, ({ record }: NamedRecord) => record.startedAt);

const suiteKey = (run: RunMetadata) => `${run.level}\u0000${run.suite}`;

const fileKey = (entry: RunEntry) => `${entry.level}\u0000${entry.file}`;

// Whether `newer` ran every file `older` ran, at the same level, and every suite it ran, which covers a run judged by
// its exit code that names no file.
const covers = (newer: RunRecord, older: RunRecord) => {
  const files = new Set(Array.map(newer.entries, fileKey));
  const ran = new Set(Array.map(newer.runs, suiteKey));

  return (
    Array.every(older.entries, (entry) => files.has(fileKey(entry))) &&
    Array.every(older.runs, (run) => ran.has(suiteKey(run)))
  );
};

// A record is kept until one newer record ran every file it ran: that run is the latest word on each of its tests, and
// a test it no longer holds was renamed or removed. A newer run of only some of the files, such as one deployed file
// run alone under the suite's name, keeps it. executor prunes by age instead (executor:e2e/sdk/run-retention.ts),
// because its runs live outside git; a committed record is the only trace of a stage torn down after its run.
export const supersededRecords = (records: ReadonlyArray<NamedRecord>): ReadonlyArray<string> => {
  const sorted = Array.sort(records, byStart);

  return Function.pipe(
    sorted,
    Array.filter((older, index) =>
      Array.some(Array.drop(sorted, index + 1), (newer) => covers(newer.record, older.record)),
    ),
    Array.map(({ name }) => name),
  );
};

// The files whose blob a record must hold: every file its plan guards and every file it ran. The runner writes these
// (recordRun in LocalRun.ts), and the check asks for them again with the plan's guards as they stood at the record's
// commit (recordProblems in PlanCheck.ts).
export const pathsToGuard = ({
  guarded,
  entries,
}: {
  readonly guarded: ReadonlyArray<string>;
  readonly entries: ReadonlyArray<RunEntry>;
}): ReadonlyArray<string> => Array.dedupe([...guarded, ...Array.map(entries, (entry) => entry.file)]);

const recordName = (record: RunRecord) => {
  const day = record.startedAt.pipe(DateTime.formatIso, String.slice(0, 10));
  const levels = Array.join(Array.dedupe(Array.map(record.runs, (run) => run.level)), "-");

  return `${day}-${String.slice(0, 10)(record.commit)}-${levels}.json`;
};

export const blobsAt = Effect.fn("Proof.blobsAt")(function* ({
  root,
  commit,
  paths,
}: {
  readonly root: string;
  readonly commit: string;
  readonly paths: ReadonlyArray<string>;
}) {
  if (!Array.isReadonlyArrayNonEmpty(paths)) {
    return {};
  }

  const listing = yield* runGit({ root, args: ["ls-tree", "-z", "--full-tree", commit, "--", ...paths] });

  return Function.pipe(
    String.split("\0")(listing),
    Array.filter((line) => line !== ""),
    Array.map((line) => {
      const [meta, file = ""] = String.split("\t")(line);
      const [, kind = "", blob = ""] = String.split(" ")(meta);

      return kind === "blob" ? Option.some([file, blob] as const) : Option.none();
    }),
    Array.getSomes,
    Record.fromEntries,
  );
});

export const readRecords = Effect.fn("Proof.readRecords")(function* ({ root }: { readonly root: string }) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(root, recordsDirectory);
  const exists = yield* fs.exists(directory);

  if (!exists) {
    return [];
  }

  const names = yield* fs.readDirectory(directory);

  return yield* Effect.forEach(
    Array.sort(
      Array.filter(names, (name) => String.endsWith(".json")(name)),
      Order.String,
    ),
    (name) =>
      Effect.gen(function* () {
        const text = yield* fs.readFileString(path.join(directory, name));
        const record = yield* decodeRecord(text).pipe(Effect.result);

        return { name, record };
      }),
    { concurrency: 1 },
  );
});

// The records that decode, for the check and the view; the check reports the others.
export const decodedRecords = (
  read: ReadonlyArray<{ readonly name: string; readonly record: Result.Result<RunRecord, unknown> }>,
): ReadonlyArray<NamedRecord> =>
  Array.filterMap(read, ({ name, record }) => Result.map(record, (decoded) => ({ name, record: decoded })));

export const writeRecord = Effect.fn("Proof.writeRecord")(function* ({
  root,
  record,
}: {
  readonly root: string;
  readonly record: RunRecord;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(root, recordsDirectory);
  const name = recordName(record);
  const text = yield* encodeRecord(record);

  const file = path.join(directory, name);
  const partial = `${file}${partialSuffix}`;

  yield* fs.makeDirectory(directory, { recursive: true });

  // A writer killed before its rename leaves a .partial file, which .gitignore keeps out of the clean-tree check.
  const names = yield* fs.readDirectory(directory);

  yield* Effect.forEach(
    Array.filter(names, (found) => String.endsWith(partialSuffix)(found)),
    (found) => fs.remove(path.join(directory, found)),
    { concurrency: 1 },
  );

  // Written whole, then renamed into place, as the receipt is (writeReceipt in LocalRun.ts), so an interrupted write
  // leaves a .partial file the check does not read, never a record that does not decode; a write that fails or is
  // interrupted removes its own.
  yield* fs.writeFileString(partial, `${text}\n`).pipe(
    Effect.andThen(fs.rename(partial, file)),
    Effect.onError(() =>
      fs
        .remove(partial)
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("Proof record partial file not removed; the next write removes it").pipe(
              Effect.annotateLogs({ file: partial, error: error.message }),
            ),
          ),
        ),
    ),
  );

  const existing = yield* readRecords({ root });
  const superseded = Array.filter(supersededRecords(decodedRecords(existing)), (found) => found !== name);

  yield* Effect.forEach(superseded, (found) => fs.remove(path.join(directory, found)), { concurrency: 1 });

  return { file: path.join(recordsDirectory, name), removed: superseded };
});
