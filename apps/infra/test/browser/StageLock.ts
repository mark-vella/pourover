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
const Group = Schema.Struct({ id: Schema.Int, leaderStart: Schema.String });

type Group = typeof Group.Type;

// The holder of one browser stage, in the shape of the proof tool's heavy-run lock (tools/proof/src/HeavyRunLock.ts):
// the command's process, when it started, the app's URL once it is up, and the process groups below it. Alchemy's dev
// sidecar starts a group of its own, which holds workerd (repos/alchemy/packages/alchemy/src/Local/RpcSpawner.ts:160-167),
// and Playwright's runner another. A run killed with SIGKILL leaves both running, so the lock names them for the next run.
// A lock written before groups carried a start time holds bare ids, which the cleanup leaves alone.
const Holder = Schema.Struct({
  pid: Schema.Int,
  command: Schema.String,
  startedAt: Schema.DateTimeUtcFromString,
  app: Schema.optional(Schema.String),
  groups: Schema.Array(Schema.Union([Group, Schema.Int])),
});

type Holder = typeof Holder.Type;

const HolderJson = Schema.fromJsonString(Holder);

const encodeHolder = Schema.encodeEffect(HolderJson);

const decodeHolder = Schema.decodeUnknownEffect(HolderJson);

// A lock this young whose holder does not decode is being written, so it counts as live, as in HeavyRunLock.ts.
const writingWithin = Duration.seconds(10);

const stopWithin = Duration.seconds(5);

// @public -- serveBrowserStack's error channel names it, and its declaration emit needs the class exported.
export class StageInUse extends Schema.TaggedError<StageInUse, { readonly brand: unique symbol }>()("StageInUse", {
  stage: Schema.String,
  holder: Schema.String,
}) {
  override get message() {
    return `The browser stage ${this.stage} is in use by ${this.holder}. Stop that run first, or use the app it serves.`;
  }
}

// @public -- holdStage's error channel names it, and its declaration emit needs the class exported.
export class ProcessTableUnreadable extends Schema.TaggedError<
  ProcessTableUnreadable,
  { readonly brand: unique symbol }
>()("ProcessTableUnreadable", { reason: Schema.String }) {
  override get message() {
    return `Could not read the whole process table: ${this.reason}.`;
  }
}

// The one command that clears what a run killed with SIGKILL leaves: its workerd and its folder under apps/infra/.alchemy.
export const cleanCommand = "pnpm --filter @pourover/infra browser:clean";

/** The checkout's root with its trailing slash, the `apps/infra/.alchemy` folder, and one stage's lock file and folder. */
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
  const [table, code] = yield* Effect.all([output, handle.exitCode], { concurrency: 2 });

  if (code !== 0) {
    return yield* ProcessTableUnreadable.make({ reason: `ps exited with ${code}` });
  }

  const rows = Array.getSomes(
    Array.map(String.split("\n")(table), (line): Option.Option<Row> => {
      const fields = Array.filter(String.split(" ")(String.trim(line)), (field) => field !== "");
      const [pid, ppid, group] = Array.map(Array.take(fields, 3), Number.parse);
      const start = Array.join(Array.take(Array.drop(fields, 3), 5), " ");
      const args = Array.join(Array.drop(fields, 8), " ");

      return Option.map(
        Option.all({
          pid: Option.flatten(Option.fromUndefinedOr(pid)),
          ppid: Option.flatten(Option.fromUndefinedOr(ppid)),
          group: Option.flatten(Option.fromUndefinedOr(group)),
        }),
        (ids) => ({ ...ids, start, args }),
      );
    }),
  );

  if (!Array.some(rows, ({ pid }) => pid === process.pid)) {
    return yield* ProcessTableUnreadable.make({ reason: "ps listed no row for this process" });
  }

  return rows;
}).pipe(
  Effect.scoped,
  Effect.catchTag("PlatformError", (error) => Effect.fail(ProcessTableUnreadable.make({ reason: error.message }))),
);

// The process groups of every process below this one, its own group left out, each with its leader's start time. A group
// whose leader has already gone is left out of this reading; one that lives a second is in an earlier one.
const groupsBelowThisProcess = Effect.gen(function* () {
  const rows = yield* processTable;

  const ownGroup = Option.match(
    Array.findFirst(rows, ({ pid }) => pid === process.pid),
    { onNone: () => process.pid, onSome: ({ group }) => group },
  );

  let below: ReadonlyArray<Row> = [];
  let parents: ReadonlyArray<number> = [process.pid];

  while (Array.isReadonlyArrayNonEmpty(parents)) {
    const current = parents;
    const children = Array.filter(rows, ({ ppid }) => Array.contains(current, ppid));

    below = Array.appendAll(below, children);
    parents = Array.map(children, ({ pid }) => pid);
  }

  const ids = Function.pipe(
    Array.map(below, ({ group }) => group),
    Array.filter((group) => group !== ownGroup),
    Array.dedupe,
  );

  return Array.getSomes(
    Array.map(ids, (id) =>
      Option.map(
        Array.findFirst(rows, ({ pid }) => pid === id),
        ({ start }): Group => ({ id, leaderStart: start }),
      ),
    ),
  );
});

const byGroup = (a: Group, b: Group) => a.id === b.id && a.leaderStart === b.leaderStart;

const describe = (holder: Holder) =>
  `process ${holder.pid}, started ${DateTime.formatIso(holder.startedAt)}${holder.app === undefined ? "" : `, serving ${holder.app}`}`;

// A holder runs while a process with its id runs its command line, so an id that another program reused frees the stage.
const isRunning = (holder: Holder, rows: ReadonlyArray<Row>) =>
  Array.some(rows, ({ pid, args }) => pid === holder.pid && args === holder.command);

const commandOf = Effect.gen(function* () {
  const rows = yield* processTable;

  return Option.match(
    Array.findFirst(rows, ({ pid }) => pid === process.pid),
    { onNone: () => "", onSome: ({ args }) => args },
  );
});

// What a stage leaves beside its folder: `pnpm shots` writes its pictures to shots/ as it goes, so a killed run's stay.
const removeLeftovers = (stage: string) =>
  stage === "browser-shots"
    ? Effect.map(Effect.flatMap(shotsFolder, removeShots), (removed) =>
        removed > 0 ? `, and removed ${removed} screenshots from shots/` : "",
      )
    : Effect.succeed("");

/**
 * Removes what an ended run of `stage` left, and prints what it found, from `rows`, a whole reading of the process table
 * that the caller takes before it touches the lock, so a reading that fails leaves the record where it was. It signals a
 * recorded process group only when it has a member and no live process has the group's id with another start time than
 * the one recorded. A live leader is then the run's own. A group whose leader has gone is the run's only while every
 * member runs from this checkout: the kernel gives no new process the id of a group that has a member (fork(2): a
 * child's id "does not match the ID of any existing process group"; `__change_pid` in Linux's kernel/pid.c frees an id
 * only when no process uses it as its own, group or session id), but a recorded group that emptied can have its id taken
 * by a later process for a group of its own, which then left while that group's members run on. Each group goes with
 * everything below its leader, whatever their group, so Chromium goes with Playwright's runner (`stopTree`,
 * tools/proof/src/processes.ts). A group it leaves running gets a line that names it and says why, and so does a group
 * recorded without a start time, by a lock from before they were recorded. Then it removes the stage's folder and, for
 * `browser-shots`, the screenshots in shots/. It runs uninterruptibly, and each group takes at most `stopWithin`.
 */
const clearEnded = Effect.fnUntraced(function* ({
  stage,
  holder,
  rows,
}: {
  readonly stage: string;
  readonly holder: Option.Option<Holder>;
  readonly rows: ReadonlyArray<Row>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* stagePaths(stage);
  const recorded = Option.match(holder, { onNone: (): Holder["groups"] => [], onSome: (found) => found.groups });
  const fromHere = ({ args }: Row) => String.includes(paths.repository)(args);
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
    ({ id, leaderStart }) => {
      const leader = Array.findFirst(rows, ({ pid }) => pid === id);
      const members = Array.filter(rows, ({ group }) => group === id);

      if (Option.isSome(leader) && leader.value.start !== leaderStart) {
        return leave(
          `left process group ${id} running: its id now belongs to a process started at ${leader.value.start}, not the one recorded, started at ${leaderStart}. ${check}`,
        );
      }

      if (!Array.isReadonlyArrayNonEmpty(members)) {
        return empty;
      }

      if (Option.isNone(leader) && !Array.every(members, fromHere)) {
        return leave(
          `left process group ${id} running: its leader has gone and not all of its ${members.length} processes run from this checkout, so its id may have come round to another program. ${check}`,
        );
      }

      return Effect.as(
        stopTree({ leader: id, stopWithin }),
        handled(Option.some(`${id} (${members.length} processes)`)),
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

  const found = Option.match(holder, {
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
    yield* Console.error(
      `browser stage ${stage}: left process groups ${Array.join(Array.map(bare, globalThis.String), ", ")} running, if they still run: the lock predates start times, so they cannot be told from a later process with the same id. Check them with \`ps -o pid,pgid,lstart,args -g <group>\` and stop those that are this checkout's workerd.`,
    );
  }
}, Effect.uninterruptible);

type Ended = Extract<Inspected, { readonly kind: "ended" }>;

type Inspected =
  | { readonly kind: "free" }
  | { readonly kind: "held"; readonly holder: string }
  | {
      readonly kind: "ended";
      readonly holder: Option.Option<Holder>;
      readonly text: string;
      readonly rows: ReadonlyArray<Row>;
    };

const inspect = Effect.fnUntraced(function* (stage: string) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* stagePaths(stage);
  const text = yield* fs.readFileString(paths.lock).pipe(Effect.option);

  if (Option.isNone(text)) {
    return { kind: "free" } satisfies Inspected;
  }

  const holder = yield* decodeHolder(text.value).pipe(Effect.option);

  if (Option.isSome(holder)) {
    // A reading that is not whole proves nothing about the holder, so the stage counts as held: judging a live run ended
    // would stop its processes.
    const rows = yield* processTable.pipe(Effect.option);

    if (Option.isNone(rows)) {
      return {
        kind: "held",
        holder: `${describe(holder.value)}, which may still run: the process table could not be read whole`,
      } satisfies Inspected;
    }

    return (
      isRunning(holder.value, rows.value)
        ? { kind: "held", holder: describe(holder.value) }
        : { kind: "ended", holder, text: text.value, rows: rows.value }
    ) satisfies Inspected;
  }

  const info = yield* fs.stat(paths.lock).pipe(Effect.option);
  const now = yield* DateTime.now;

  const writing = Option.exists(
    Option.flatMap(info, ({ mtime }) => mtime),
    (mtime) => Duration.isLessThanOrEqualTo(DateTime.distance(DateTime.makeUnsafe(mtime), now), writingWithin),
  );

  return (
    writing ? { kind: "held", holder: "a run that is starting" } : { kind: "ended", holder, text: text.value, rows: [] }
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
 * Moves the lock judged ended to `aside`, then checks that what moved is the lock it judged. When another run replaced it
 * in between, it puts that lock back and answers false, so only one run acts on an ended lock. Either way the caller then
 * removes `aside`. Copied from takeOver in tools/proof/src/HeavyRunLock.ts:141-182, which the package does not export.
 */
const moveAside = Effect.fnUntraced(function* ({
  stage,
  aside,
  judged,
}: {
  readonly stage: string;
  readonly aside: string;
  readonly judged: string;
}) {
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

export type StageLock = {
  // This stage's folder, which the command works in, so Alchemy's state, logs, bundles and workerd storage land there.
  readonly folder: string;
  // Records the process groups below this process, so the next run can stop them when this one is killed.
  readonly recordGroups: Effect.Effect<void, never, ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem>;
  // Records the app's URL, which a refused second run prints.
  readonly recordApp: (input: { readonly app: string }) => Effect.Effect<void, never, FileSystem.FileSystem>;
};

/**
 * Takes `stage` for this process, or fails with {@link StageInUse} while another running process holds it. A holder
 * that has ended, such as a run killed with SIGKILL, is cleared first. Closing the scope removes the stage's folder and
 * then the lock, so it runs after the stack's own release has destroyed the stack.
 */
export const holdStage = Effect.fn("BrowserStack.holdStage")(function* ({ stage }: { readonly stage: string }) {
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
  yield* Effect.uninterruptible(
    Effect.gen(function* () {
      const ended = yield* Effect.acquireRelease(take, () => release);
      const folderLeft = yield* fs.exists(paths.folder);

      // A folder with no lock is what a run killed before it wrote its lock leaves.
      if (Option.isSome(ended)) {
        yield* clearEnded({ stage, holder: ended.value.holder, rows: ended.value.rows });
      } else if (folderLeft) {
        yield* clearEnded({ stage, holder: Option.none(), rows: [] });
      }
    }),
  );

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
      const merged = Array.dedupeWith(Array.appendAll(known, found), byGroup);

      return merged.length === known.length ? Option.none() : Option.some({ ...current, groups: merged });
    });
  });

  const recordApp = ({ app }: { readonly app: string }) => update((current) => Option.some({ ...current, app }));

  yield* fs.makeDirectory(paths.folder, { recursive: true });

  return { folder: paths.folder, recordGroups, recordApp } satisfies StageLock;
});

/** Runs `effect` while recording, every second, the process groups it starts below this process. */
export const recordingGroups =
  (lock: StageLock) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.raceFirst(
      Effect.tap(effect, () => lock.recordGroups),
      Effect.andThen(Effect.repeat(lock.recordGroups, Schedule.spaced(Duration.seconds(1))), Effect.never),
    );

/** Clears a stage whose run has ended, for {@link cleanCommand}. A stage still held is left as it is, and named. */
export const cleanStage = Effect.fn("BrowserStack.cleanStage")(function* ({ stage }: { readonly stage: string }) {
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
    yield* clearEnded({ stage, holder: Option.none(), rows: [] });
    yield* removeIfEmpty(paths.base);

    return;
  }

  // Claims the lock first, as the takeover does, so a run that took the stage over meanwhile keeps its lock and folder. A
  // clean-up that fails puts the record back for the next try.
  const aside = `${paths.lock}.${process.pid}.clean`;

  const claimed = yield* Effect.uninterruptible(
    Effect.gen(function* () {
      const moved = yield* moveAside({ stage, aside, judged: found.text });

      if (moved) {
        yield* clearEnded({ stage, holder: found.holder, rows: found.rows }).pipe(
          Effect.onError(() => Effect.ignore(fs.rename(aside, paths.lock))),
        );
      }

      yield* fs.remove(aside, { force: true });

      return moved;
    }),
  );

  if (!claimed) {
    yield* Console.error(`browser stage ${stage}: another run took it over meanwhile, so it is left to that run.`);

    return;
  }

  yield* removeIfEmpty(paths.base);
});
