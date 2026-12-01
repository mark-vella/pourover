import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import { exists } from "./processes.ts";

export const LockHolder = Schema.Struct({
  token: Schema.String,
  root: Schema.String,
  commit: Schema.String,
  startedAt: Schema.DateTimeUtcFromString,
  pid: Schema.Int,
  group: Schema.optional(Schema.Int),
});

export type LockHolder = typeof LockHolder.Type;

const LockHolderJson = Schema.fromJsonString(LockHolder);

const encodeHolder = Schema.encodeEffect(LockHolderJson);

const decodeHolder = Schema.decodeUnknownEffect(LockHolderJson);

// One try at the lock: taken, or held by someone else, whom the waiting line names.
type Attempt = { readonly taken: true } | { readonly taken: false; readonly holder: Option.Option<LockHolder> };

export type LockTimings = {
  readonly staleAfter: Duration.Duration;
  readonly poll: Duration.Duration;
};

// A lock file younger than staleAfter counts as live whatever it holds, so one being written, or one from a version
// that kept no process id, is never taken over.
export const defaultTimings: LockTimings = {
  staleAfter: Duration.seconds(60),
  poll: Duration.seconds(5),
};

// One file for the user, as Alchemy keeps its local dev registry, so runs from every clone and worktree take turns.
// An empty XDG_STATE_HOME counts as unset, as the XDG spec says.
export const heavyRunLockPath = Effect.fn("Proof.heavyRunLockPath")(function* () {
  const path = yield* Path.Path;
  const home = yield* Config.String("HOME");
  const state = yield* Config.String("XDG_STATE_HOME").pipe(Config.withDefault(""));
  const base = state === "" ? path.join(home, ".local", "state") : state;

  return path.join(base, "pourover-proof", "heavy-run.lock");
});

// The holder's own process, or the suite it started in its own process group, is still running. A suite outlives a
// runner killed with SIGKILL, which no handler can catch, so its group keeps the lock live until it ends too.
const isRunning = (holder: LockHolder) =>
  Effect.map(
    Effect.all([exists(holder.pid), holder.group === undefined ? Effect.succeed(false) : exists(-holder.group)], {
      concurrency: 1,
    }),
    ([runner, suite]) => runner || suite,
  );

type Found = {
  readonly text: Option.Option<string>;
  readonly holder: Option.Option<LockHolder>;
  readonly mtime: Option.Option<Date>;
};

const inspect = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(file).pipe(Effect.option);
  const info = yield* fs.stat(file).pipe(Effect.option);

  const holder = yield* Option.match(text, {
    onNone: () => Effect.succeed(Option.none<LockHolder>()),
    onSome: (found) => decodeHolder(found).pipe(Effect.option),
  });

  return { text, holder, mtime: Option.flatMap(info, (found) => found.mtime) } satisfies Found;
});

const isLive = Effect.fnUntraced(function* (found: Found, staleAfter: Duration.Duration) {
  const now = yield* DateTime.now;

  const fresh = Option.exists(found.mtime, (mtime) =>
    Duration.isLessThanOrEqualTo(DateTime.distance(DateTime.makeUnsafe(mtime), now), staleAfter),
  );

  if (fresh) {
    return true;
  }

  return yield* Option.match(found.holder, { onNone: () => Effect.succeed(false), onSome: isRunning });
});

const describe = (holder: Option.Option<LockHolder>) =>
  Option.match(holder, {
    onNone: () => "another run",
    onSome: ({ root, commit, startedAt, pid }) =>
      `the run in ${root} at ${commit} (process ${pid}), started ${DateTime.formatIso(startedAt)}`,
  });

export type HeavyRunLock = {
  // Records the process group of the suite the run is starting, or that none runs, so a waiter sees it.
  readonly running: (input: {
    readonly group: Option.Option<number>;
  }) => Effect.Effect<void, never, FileSystem.FileSystem>;
};

// Waits while another run holds the lock, and releases it when the scope closes.
export const holdHeavyRunLock = Effect.fn("Proof.holdHeavyRunLock")(function* ({
  file,
  root,
  commit,
  timings,
}: {
  readonly file: string;
  readonly root: string;
  readonly commit: string;
  readonly timings: LockTimings;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const token = yield* random.uuidV4();
  const startedAt = yield* DateTime.now;
  const holder: LockHolder = { token, root, commit, startedAt, pid: process.pid };
  const text = yield* encodeHolder(holder);

  yield* fs.makeDirectory(path.dirname(file), { recursive: true });

  const tryCreate = fs.writeFileString(file, text, { flag: "wx" }).pipe(
    Effect.as(true),
    Effect.catchReason("PlatformError", "AlreadyExists", () => Effect.succeed(false)),
  );

  // Moves the dead lock aside, then checks that what moved is the lock it judged dead. When another waiter replaced it
  // in between, it puts that lock back, so only one waiter takes a dead lock over.
  const takeOver = Effect.fnUntraced(function* (judged: string) {
    const aside = `${file}.${token}.stale`;

    const moved = yield* fs.rename(file, aside).pipe(
      Effect.as(true),
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(false)),
    );

    if (!moved) {
      return false;
    }

    const movedText = yield* fs.readFileString(aside);

    // A third run that created the lock after the move holds it now, so the moved lock's holder may run beside it.
    const putBack = Effect.gen(function* () {
      const other = yield* decodeHolder(movedText).pipe(Effect.option);

      yield* fs
        .link(aside, file)
        .pipe(
          Effect.catchReason("PlatformError", "AlreadyExists", () =>
            Console.error(
              `proof: could not put back the heavy-run lock of ${describe(other)}, which another run took meanwhile; the two may run side by side`,
            ),
          ),
        );
    });

    const restore = movedText === judged ? Effect.void : putBack;

    yield* restore;
    yield* fs.remove(aside, { force: true });

    if (movedText !== judged) {
      return false;
    }

    return yield* tryCreate;
  });

  const waitOrTakeOver = Effect.gen(function* () {
    const found = yield* inspect(file);
    const live = yield* isLive(found, timings.staleAfter);

    if (live || Option.isNone(found.text)) {
      return { taken: false, holder: found.holder } satisfies Attempt;
    }

    yield* Console.error(`proof: taking over the heavy-run lock of ${describe(found.holder)}, which has ended`);

    const taken = yield* takeOver(found.text.value);

    return (taken ? { taken } : { taken, holder: found.holder }) satisfies Attempt;
  });

  const attempt = Effect.flatMap(
    tryCreate,
    (created): Effect.Effect<Attempt, PlatformError.PlatformError, FileSystem.FileSystem> =>
      created ? Effect.succeed({ taken: true }) : waitOrTakeOver,
  );

  const isMine = inspect(file).pipe(
    Effect.map((found) => Option.exists(found.holder, (current) => current.token === token)),
  );

  const lost = Console.error(
    `proof: this run no longer holds the heavy-run lock ${file}, so another run may be running beside it.`,
  );

  const release = Effect.gen(function* () {
    const mine = yield* isMine;

    yield* mine ? fs.remove(file, { force: true }) : lost;
  }).pipe(
    Effect.catch((error) => Console.error(`proof: could not release the heavy-run lock ${file}: ${error.message}`)),
  );

  const acquire = Effect.acquireRelease(attempt, (result) => (result.taken ? release : Effect.void));

  // acquireRelease runs each attempt uninterruptibly, and the repeat waits between attempts, so Ctrl-C stops a waiter.
  const first = yield* acquire;

  if (!first.taken) {
    yield* Console.error(
      `proof: waiting for ${describe(first.holder)}. One heavy run at a time on this machine (lock ${file}).`,
    );
    yield* acquire.pipe(Effect.repeat({ schedule: Schedule.spaced(timings.poll), until: (result) => result.taken }));
  }

  const next = `${file}.${token}.next`;

  const running = Effect.fnUntraced(
    function* ({ group }: { readonly group: Option.Option<number> }) {
      const mine = yield* isMine;

      if (!mine) {
        return yield* lost;
      }

      const updated = yield* encodeHolder({ ...holder, group: Option.getOrUndefined(group) });

      yield* fs.writeFileString(next, updated);

      return yield* fs.rename(next, file);
    },
    Effect.catch((error) => Console.error(`proof: could not update the heavy-run lock ${file}: ${error.message}`)),
  );

  return { running } satisfies HeavyRunLock;
});
