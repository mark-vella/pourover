import * as Array from "effect/Array";
import * as Console from "effect/Console";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Number from "effect/Number";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";
import * as SynchronizedRef from "effect/SynchronizedRef";

import { stopTree } from "@pourover/proof/processes";

import { removeShots, shotsFolder } from "./shotFiles.ts";

// A process group the run started, known by its leader's start time as well as its id, so a later process that takes
// the id is not taken for it. The start time is `ps -o lstart=` under the C locale and UTC, which Linux and macOS both
// print, in whole seconds. That is enough: Linux hands out ids in turn, the next free one after the last
// (`idr_alloc_cyclic` in kernel/pid.c), up to `kernel.pid_max`, 4,194,304 on this machine, so an id comes round again
// only after millions of other processes, never within the second its earlier holder started.
type Group = typeof Group.Type;

const Group = Schema.Struct({ id: Schema.Int, leaderStart: Schema.String });

type RecordedGroup = Group | number;

// The holder of one browser stage, in the shape of the proof tool's heavy-run lock (tools/proof/src/HeavyRunLock.ts):
// the command's process, when it started, the app's URL once it is up, and the process groups below it. Alchemy's dev
// sidecar starts a group of its own, which holds workerd (repos/alchemy/packages/alchemy/src/Local/RpcSpawner.ts:160-167),
// and Playwright's runner another. A run killed with SIGKILL leaves both running, so the lock names them for the next run.
// A lock written before groups carried a start time holds bare ids, which the cleanup leaves alone.
type Holder = typeof Holder.Type;

const Holder = Schema.Struct({
  pid: Schema.Int,
  command: Schema.String,
  startedAt: Schema.DateTimeUtcFromString,
  app: Schema.String.pipe(Schema.optional),
  groups: Schema.Array(Schema.Union([Group, Schema.Int])),
});

const HolderJson = Schema.fromJsonString(Holder);

const encodeHolder = Schema.encodeEffect(HolderJson);

const decodeHolder = Schema.decodeUnknownEffect(HolderJson);

// A lock this young whose holder does not decode is being written, so it counts as live, as in HeavyRunLock.ts.
const writingWithin = Duration.seconds(10);

const stopWithin = Duration.seconds(5);

/**
 * Error raised when another live browser stage process already holds the requested stage lock.
 *
 * @public -- `holdStage` and `serveBrowserStack` name it in their emitted declaration error channels.
 */
export class StageInUse extends Schema.TaggedError<StageInUse, { readonly brand: unique symbol }>()("StageInUse", {
  stage: Schema.String,
  holder: Schema.String,
}) {
  override get message() {
    return `The browser stage ${this.stage} is in use by ${this.holder}. Stop that run first, or use the app it serves.`;
  }
}

/**
 * Error raised when `ps` fails or returns an incomplete process table that cannot safely judge a stage lock.
 *
 * @public -- `holdStage` and `serveBrowserStack` name it in their emitted declaration error channels.
 */
export class ProcessTableUnreadable extends Schema.TaggedError<
  ProcessTableUnreadable,
  { readonly brand: unique symbol }
>()("ProcessTableUnreadable", { reason: Schema.String }) {
  override get message() {
    return `Could not read the whole process table: ${this.reason}. Retry after the system settles or clean the stage manually.`;
  }
}

/** Shell command that cleans leftover workerd processes and Alchemy folders after a SIGKILL. */
export const cleanCommand = "pnpm --filter @pourover/infra browser:clean";

/** Returns the checkout root, `.alchemy` folder, stage lock file path, and stage working folder. */
const stagePaths = Effect.fnUntraced(function* (stage: string) {
  const path = yield* Path.Path;
  const repository = yield* path.fromFileUrl(new URL("../../../..", import.meta.url));
  const base = yield* path.fromFileUrl(new URL("../../.alchemy", import.meta.url));

  return { repository, base, lock: path.join(base, `${stage}.lock`), folder: path.join(base, stage) };
});

type Row = {
  readonly pid: number;
  readonly ppid: number;
  readonly group: number;
  readonly start: string;
  readonly args: string;
};

// Every process with its parent, group, start time and command line, read from `ps`, which Linux and macOS both have,
// as tools/proof/src/processes.ts reads it. `ps` runs in this process's own group (`detached: false`;
// effect/src/process/ChildProcess.ts:578-580 makes every child a group leader by default), so no reading records it.
// That group is the terminal's, so Ctrl+C reaches `ps` too and can cut a reading short, and Effect's `string` helper
// returns what was read without looking at the exit status. So a reading counts only when `ps` exited 0 and listed
// this process; any other fails with ProcessTableUnreadable, and no caller takes it for an empty table.
const processTable = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const handle = yield* spawner.spawn(
    ChildProcess.make("ps", ["-A", "-o", "pid=", "-o", "ppid=", "-o", "pgid=", "-o", "lstart=", "-o", "args="], {
      detached: false,
      env: { LC_ALL: "C", TZ: "UTC" },
      extendEnv: true,
      stderr: "ignore",
    }),
  );

  const output = handle.stdout.pipe(Stream.decodeText(), Stream.mkString);

  const [table] = yield* Effect.all([output, handle.exitCode], { concurrency: 2 }).pipe(
    Effect.filterOrFail(
      ([, code]) => code === 0,
      ([, code]) => ProcessTableUnreadable.make({ reason: `ps exited with ${code}` }),
    ),
  );

  const rows = Function.pipe(
    table,
    String.split("\n"),
    Array.map((line): Option.Option<Row> => {
      const fields = Function.pipe(
        line,
        String.trim,
        String.split(" "),
        Array.filter((field) => field !== ""),
      );

      const [pid, ppid, group] = Function.pipe(fields, Array.take(3), Array.map(Number.parse));
      const start = Function.pipe(fields, Array.drop(3), Array.take(5), Array.join(" "));
      const args = Function.pipe(fields, Array.drop(8), Array.join(" "));

      return Option.map(
        Option.all({
          pid: Option.flatten(Option.fromUndefinedOr(pid)),
          ppid: Option.flatten(Option.fromUndefinedOr(ppid)),
          group: Option.flatten(Option.fromUndefinedOr(group)),
        }),
        (ids) => ({ ...ids, start, args }),
      );
    }),
    Array.getSomes,
  );

  if (!Array.some(rows, (row) => row.pid === process.pid)) {
    return yield* ProcessTableUnreadable.make({ reason: "ps listed no row for this process" });
  }

  return rows;
}).pipe(
  Effect.scoped,
  Effect.catchTag("PlatformError", (error) => ProcessTableUnreadable.make({ reason: error.message })),
);

// The process groups of every process below this one, its own group left out, each with its leader's start time. A group
// whose leader has already gone is left out of this reading; one that lives a second is in an earlier one.
const groupsBelowThisProcess = Effect.gen(function* () {
  const rows = yield* processTable;

  const ownGroup = Option.match(
    Array.findFirst(rows, (row) => row.pid === process.pid),
    { onNone: () => process.pid, onSome: (row) => row.group },
  );

  let below: ReadonlyArray<Row> = [];
  let parents: ReadonlyArray<number> = [process.pid];

  while (Array.isReadonlyArrayNonEmpty(parents)) {
    const current = parents;
    const children = Array.filter(rows, (row) => Array.contains(current, row.ppid));

    below = Array.appendAll(below, children);
    parents = Array.map(children, (row) => row.pid);
  }

  const ids = Function.pipe(
    below,
    Array.map((row) => row.group),
    Array.filter((group) => group !== ownGroup),
    Array.dedupe,
  );

  return Function.pipe(
    ids,
    Array.map((id) =>
      Option.map(
        Array.findFirst(rows, (row) => row.pid === id),
        (row): Group => ({ id, leaderStart: row.start }),
      ),
    ),
    Array.getSomes,
  );
});

const byGroup = (a: Group, b: Group) => a.id === b.id && a.leaderStart === b.leaderStart;

const describe = (holder: Holder) =>
  `process ${holder.pid}, started ${DateTime.formatIso(holder.startedAt)}${holder.app === undefined ? "" : `, serving ${holder.app}`}`;

// A holder runs while a process with its id runs its command line, so an id that another program reused frees the stage.
const isRunning = (holder: Holder, rows: ReadonlyArray<Row>) =>
  Array.some(rows, (row) => row.pid === holder.pid && row.args === holder.command);

const commandOf = processTable.pipe(
  Effect.map((rows) =>
    Option.match(
      Array.findFirst(rows, (row) => row.pid === process.pid),
      { onNone: () => "", onSome: (row) => row.args },
    ),
  ),
);

// What a stage leaves beside its folder: `pnpm shots` writes its pictures to shots/ as it goes, so a killed run's stay.
const removeLeftovers = (stage: string) =>
  stage === "browser-shots"
    ? shotsFolder.pipe(
        Effect.flatMap(removeShots),
        Effect.map((removed) => (removed > 0 ? `, and removed ${removed} screenshots from shots/` : "")),
      )
    : Effect.succeed("");

/**
 * Removes leftover processes, stage folder, and screenshots for an ended run of `stage` using a pre-read process table.
 *
 * Signals a recorded process group only when it has a member and no live process has the group's id with a different
 * start time than recorded, or (if leaderless) every member runs from this checkout. Each group goes with everything
 * below its leader (`stopTree`). Runs uninterruptibly, with each group bounded by `stopWithin`.
 */
const clearEnded = Effect.fnUntraced(function* (input: {
  readonly stage: string;
  readonly maybeHolder: Option.Option<Holder>;
  readonly rows: ReadonlyArray<Row>;
}) {
  const { stage, maybeHolder, rows } = input;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* stagePaths(stage);

  const recorded: ReadonlyArray<RecordedGroup> = Option.match(maybeHolder, {
    onNone: () => [],
    onSome: (found) => found.groups,
  });

  const fromHere = (row: Row) => Function.pipe(row.args, String.includes(paths.repository));
  const check = "Check it with `ps -o pid,pgid,lstart,args -g <group>` and stop it if it is this checkout's workerd.";

  const [groups, bare] = Array.partition(recorded, (group): Result.Result<Group, number> =>
    Predicate.isNumber(group) ? Result.fail(group) : Result.succeed(group),
  );

  // A group the clean-up leaves running fails with its line; one it handles succeeds, with its line when it stopped it.
  type Outcome = Result.Result<Option.Option<string>, string>;

  const leave = (line: string) => Effect.succeed<Outcome>(Result.fail(line));
  const handled = (stopped: Option.Option<string>): Outcome => Result.succeed(stopped);
  const nothing: Outcome = Result.succeed(Option.none());
  const empty = Effect.succeed(nothing);

  const outcomes = yield* Effect.forEach(
    groups,
    (group) => {
      const maybeLeader = Array.findFirst(rows, (row) => row.pid === group.id);
      const members = Array.filter(rows, (row) => row.group === group.id);

      if (Option.isSome(maybeLeader) && maybeLeader.value.start !== group.leaderStart) {
        return leave(
          `left process group ${group.id} running: its id now belongs to a process started at ${maybeLeader.value.start}, not the one recorded, started at ${group.leaderStart}. ${check}`,
        );
      }

      if (!Array.isReadonlyArrayNonEmpty(members)) {
        return empty;
      }

      if (Option.isNone(maybeLeader) && !Array.every(members, fromHere)) {
        return leave(
          `left process group ${group.id} running: its leader has gone and not all of its ${members.length} processes run from this checkout, so its id may have come round to another program. ${check}`,
        );
      }

      return Effect.as(
        stopTree({ leader: group.id, stopWithin }),
        handled(Option.some(`${group.id} (${members.length} processes)`)),
      );
    },
    { concurrency: 1 },
  );

  const [done, skipped] = Array.partition(outcomes, Function.identity);
  const stopped = Array.getSomes(done);
  const left = skipped.length + bare.length;

  const folder = yield* fs.exists(paths.folder);

  yield* fs.remove(paths.folder, { recursive: true, force: true });

  const leftovers = yield* removeLeftovers(stage);

  const found = Option.match(maybeHolder, {
    onNone: () => "a folder with no running holder",
    onSome: (ended) => `the run of ${describe(ended)}`,
  });

  const leftText = left > 0 ? `, left ${left} running, named below,` : "";

  const groupsText = Array.match(stopped, {
    onEmpty: () => (left > 0 ? `stopped none of its process groups${leftText}` : "none of its processes was running"),
    onNonEmpty: (named) => `stopped its process group ${Array.join(named, ", ")}${leftText}`,
  });

  const folderText = folder ? `removed ${paths.folder}` : `${paths.folder} was already gone`;

  yield* Console.error(
    `browser stage ${stage}: found ${found}, which has ended; ${groupsText} and ${folderText}${leftovers}.`,
  );

  yield* Effect.forEach(skipped, (line) => Console.error(`browser stage ${stage}: ${line}`), {
    concurrency: 1,
    discard: true,
  });

  if (Array.isReadonlyArrayNonEmpty(bare)) {
    const bareList = Function.pipe(bare, Array.map(globalThis.String), Array.join(", "));

    yield* Console.error(
      `browser stage ${stage}: left process groups ${bareList} running, if they still run: the lock predates start times, so they cannot be told from a later process with the same id. Check them with \`ps -o pid,pgid,lstart,args -g <group>\` and stop those that are this checkout's workerd.`,
    );
  }
}, Effect.uninterruptible);

type Ended = {
  readonly kind: "ended";
  readonly maybeHolder: Option.Option<Holder>;
  readonly text: string;
  readonly rows: ReadonlyArray<Row>;
};

type Inspected = { readonly kind: "free" } | { readonly kind: "held"; readonly holder: string } | Ended;

const inspect = Effect.fnUntraced(function* (stage: string) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* stagePaths(stage);
  const maybeText = yield* fs.readFileString(paths.lock).pipe(Effect.option);

  if (Option.isNone(maybeText)) {
    return { kind: "free" } satisfies Inspected;
  }

  const maybeHolder = yield* decodeHolder(maybeText.value).pipe(Effect.option);

  if (Option.isSome(maybeHolder)) {
    // A reading that is not whole proves nothing about the holder, so the stage counts as held: judging a live run ended
    // would stop its processes.
    const maybeRows = yield* processTable.pipe(Effect.option);

    if (Option.isNone(maybeRows)) {
      return {
        kind: "held",
        holder: `${describe(maybeHolder.value)}, which may still run: the process table could not be read whole`,
      } satisfies Inspected;
    }

    return (
      isRunning(maybeHolder.value, maybeRows.value)
        ? { kind: "held", holder: describe(maybeHolder.value) }
        : { kind: "ended", maybeHolder, text: maybeText.value, rows: maybeRows.value }
    ) satisfies Inspected;
  }

  const maybeInfo = yield* fs.stat(paths.lock).pipe(Effect.option);
  const now = yield* DateTime.now;

  const writing = Function.pipe(
    maybeInfo,
    Option.flatMap((stat) => stat.mtime),
    Option.exists((mtime) =>
      Duration.isLessThanOrEqualTo(DateTime.distance(DateTime.makeUnsafe(mtime), now), writingWithin),
    ),
  );

  return (
    writing
      ? { kind: "held", holder: "a run that is starting" }
      : { kind: "ended", maybeHolder, text: maybeText.value, rows: [] }
  ) satisfies Inspected;
});

// apps/infra/.alchemy goes too when nothing else is in it. `test:browser` and the local suites keep their state there, so
// a folder that holds anything stays.
const removeIfEmpty = Effect.fnUntraced(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const entries = yield* fs.readDirectory(folder).pipe(Effect.orElseSucceed(() => [""]));

  if (!Array.isReadonlyArrayNonEmpty(entries)) {
    yield* fs.remove(folder, { recursive: true }).pipe(Effect.ignore);
  }
});

/**
 * Moves the lock judged ended to `aside` and verifies its content, putting it back if another run replaced it first.
 *
 * Either way the caller removes `aside`. Mirrors `takeOver` in `tools/proof/src/HeavyRunLock.ts:141-182`.
 */
const moveAside = Effect.fnUntraced(function* (input: {
  readonly stage: string;
  readonly aside: string;
  readonly judged: string;
}) {
  const { stage, aside, judged } = input;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* stagePaths(stage);

  const moved = yield* fs.rename(paths.lock, aside).pipe(
    Effect.as(true),
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(false)),
  );

  if (!moved) {
    return false;
  }

  const movedText = yield* fs.readFileString(aside);

  const putBack = fs
    .link(aside, paths.lock)
    .pipe(
      Effect.catchReason("PlatformError", "AlreadyExists", () =>
        Console.error(
          `browser stage ${stage}: could not put back the lock of another run, which a third run took meanwhile; the two may run side by side`,
        ),
      ),
    );

  yield* movedText === judged ? Effect.void : putBack;

  return movedText === judged;
});

/** Handle for an acquired local browser stage lock and its isolated Alchemy directory. */
export type StageLock = {
  /** Stage working directory where Alchemy state, logs, bundles, and workerd storage land. */
  readonly folder: string;
  /** Records process groups spawned below this process so the next run can clean them after a SIGKILL. */
  readonly recordGroups: Effect.Effect<void, never, ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem>;
  /** Records the served app URL in the lock file for display to refused concurrent runs. */
  readonly recordApp: (input: { readonly app: string }) => Effect.Effect<void, never, FileSystem.FileSystem>;
};

/**
 * Takes `stage` for this process, or fails with {@link StageInUse} while another running process holds it.
 *
 * Clears any ended holder first, and removes the stage folder and lock when the enclosing scope closes.
 */
export const holdStage = Effect.fn("BrowserStack.holdStage")(function* (input: { readonly stage: string }) {
  const { stage } = input;
  const fs = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  const paths = yield* stagePaths(stage);
  const token = yield* random.uuidV4();
  const startedAt = yield* DateTime.now;
  const command = yield* commandOf;
  const first: Holder = { pid: process.pid, command, startedAt, groups: [] };

  yield* fs.makeDirectory(paths.base, { recursive: true });

  const tryCreate = Effect.flatMap(encodeHolder(first), (text) =>
    fs.writeFileString(paths.lock, text, { flag: "wx" }).pipe(
      Effect.as(true),
      Effect.catchReason("PlatformError", "AlreadyExists", () => Effect.succeed(false)),
    ),
  );

  // Takes an ended lock over: only the run whose move aside found the lock it judged creates its own.
  const takeOver = Effect.fnUntraced(function* (judged: string) {
    const aside = `${paths.lock}.${token}.stale`;
    const claimed = yield* moveAside({ stage, aside, judged });

    yield* fs.remove(aside, { force: true });

    if (!claimed) {
      return false;
    }

    return yield* tryCreate;
  });

  const take = Effect.gen(function* () {
    const created = yield* tryCreate;

    if (created) {
      return Option.none<Ended>();
    }

    const found = yield* inspect(stage);

    if (found.kind === "held") {
      return yield* StageInUse.make({ stage, holder: found.holder });
    }

    const taken = yield* found.kind === "ended" ? takeOver(found.text) : tryCreate;

    if (!taken) {
      return yield* StageInUse.make({ stage, holder: "another run that started at the same moment" });
    }

    return found.kind === "ended" ? Option.some(found) : Option.none();
  });

  const release = Effect.gen(function* () {
    yield* fs.remove(paths.folder, { recursive: true, force: true });
    yield* fs.remove(paths.lock, { force: true });
    yield* removeIfEmpty(paths.base);
  }).pipe(Effect.catch((error) => Console.error(`browser stage ${stage}: could not clean up: ${error.message}`)));

  // Taking an ended lock replaces its record with this run's, so the take and the clean-up are one uninterruptible step:
  // an interrupt between them would leave the ended run's groups named nowhere.
  yield* Effect.gen(function* () {
    const maybeEnded = yield* Effect.acquireRelease(take, () => release);
    const folderLeft = yield* fs.exists(paths.folder);

    // A folder with no lock is what a run killed before it wrote its lock leaves.
    if (Option.isSome(maybeEnded)) {
      yield* clearEnded({ stage, maybeHolder: maybeEnded.value.maybeHolder, rows: maybeEnded.value.rows });
    } else if (folderLeft) {
      yield* clearEnded({ stage, maybeHolder: Option.none(), rows: [] });
    }
  }).pipe(Effect.uninterruptible);

  const holder = yield* SynchronizedRef.make(first);

  // Writes the next holder beside the lock and renames it over, under the ref's permit, so two updates never interleave.
  const update = (next: (current: Holder) => Option.Option<Holder>) =>
    SynchronizedRef.updateEffect(holder, (current) =>
      Option.match(next(current), {
        onNone: () => Effect.succeed(current),
        onSome: (written) =>
          Effect.gen(function* () {
            const text = yield* encodeHolder(written);
            const temporary = `${paths.lock}.next`;

            yield* fs.writeFileString(temporary, text);
            yield* fs.rename(temporary, paths.lock);
          }).pipe(
            Effect.catch((error) =>
              Console.error(`browser stage ${stage}: could not update its lock: ${error.message}`),
            ),
            Effect.as(written),
          ),
      }),
    );

  const recordGroups = Effect.gen(function* () {
    const found = yield* groupsBelowThisProcess.pipe(Effect.orElseSucceed((): ReadonlyArray<Group> => []));

    yield* update((current) => {
      const known = Array.filter(current.groups, (group): group is Group => !Predicate.isNumber(group));
      const merged = Function.pipe(known, Array.appendAll(found), Array.dedupeWith(byGroup));

      return merged.length === known.length ? Option.none() : Option.some({ ...current, groups: merged });
    });
  });

  const recordApp = (appInput: { readonly app: string }) =>
    update((current) => Option.some({ ...current, app: appInput.app }));

  yield* fs.makeDirectory(paths.folder, { recursive: true });

  return { folder: paths.folder, recordGroups, recordApp } satisfies StageLock;
});

/** Runs `effect` while recording, every second, the process groups it starts below this process. */
export const recordingGroups =
  (lock: StageLock) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.raceFirst(
      Effect.tap(effect, () => lock.recordGroups),
      lock.recordGroups.pipe(Effect.repeat(Schedule.spaced(Duration.seconds(1))), Effect.andThen(Effect.never)),
    );

/** Clears a stage whose run has ended, for {@link cleanCommand}, leaving any live holder untouched. */
export const cleanStage = Effect.fn("BrowserStack.cleanStage")(function* (input: { readonly stage: string }) {
  const { stage } = input;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* stagePaths(stage);
  const found = yield* inspect(stage);

  if (found.kind === "held") {
    yield* Console.error(`browser stage ${stage}: in use by ${found.holder}, so it is left as it is.`);

    return;
  }

  const folder = yield* fs.exists(paths.folder);

  if (found.kind === "free" && !folder) {
    yield* Console.error(`browser stage ${stage}: nothing is left.`);

    return;
  }

  if (found.kind === "free") {
    yield* clearEnded({ stage, maybeHolder: Option.none(), rows: [] });
    yield* removeIfEmpty(paths.base);

    return;
  }

  // Claims the lock first, as the takeover does, so a run that took the stage over meanwhile keeps its lock and folder. A
  // clean-up that fails puts the record back for the next try.
  const aside = `${paths.lock}.${process.pid}.clean`;

  const claimed = yield* Effect.gen(function* () {
    const moved = yield* moveAside({ stage, aside, judged: found.text });

    if (moved) {
      yield* clearEnded({ stage, maybeHolder: found.maybeHolder, rows: found.rows }).pipe(
        Effect.onError(() => Effect.ignore(fs.rename(aside, paths.lock))),
      );
    }

    yield* fs.remove(aside, { force: true });

    return moved;
  }).pipe(Effect.uninterruptible);

  if (!claimed) {
    yield* Console.error(`browser stage ${stage}: another run took it over meanwhile, so it is left to that run.`);

    return;
  }

  yield* removeIfEmpty(paths.base);
});
