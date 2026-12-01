import * as Array from "effect/Array";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Record from "effect/Record";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as TestConsole from "effect/testing/TestConsole";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, layer } from "@effect/vitest";

import { exists } from "@pourover/proof/processes";

import { removeShots } from "./shotFiles.ts";
import { cleanStage, holdStage } from "./StageLock.ts";

// The real clock, process table and file system: the lock reads `ps` and the stage's files under apps/infra/.alchemy.
const services = Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto);

const LockFile = Schema.fromJsonString(Schema.Struct({ groups: Schema.Array(Schema.Unknown) }));

// A stage of its own for each test, so no test meets a `dev:local` or `pnpm shots` of this checkout; whatever the test
// leaves of it is removed when its scope closes.
const testStage = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const id = yield* random.uuidV4();
  const stage = `lock-test-${id}`;
  const base = yield* path.fromFileUrl(new URL("../../.alchemy", import.meta.url));
  const lock = path.join(base, `${stage}.lock`);

  yield* Effect.addFinalizer(() =>
    Effect.ignore(
      Effect.all(
        [fs.remove(lock, { force: true }), fs.remove(path.join(base, stage), { recursive: true, force: true })],
        { concurrency: 1 },
      ),
    ),
  );

  return { stage, base, lock };
});

// The id of a process that has ended, for a holder that is no longer running.
const endedPid = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const handle = yield* spawner.spawn(ChildProcess.make("true"));

  yield* handle.exitCode;

  return handle.pid;
}).pipe(Effect.scoped);

// A lock whose holder has ended, as a run killed with SIGKILL leaves it.
const plantEnded = Effect.fnUntraced(function* ({
  base,
  lock,
  groups,
}: {
  readonly base: string;
  readonly lock: string;
  readonly groups: ReadonlyArray<unknown>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const pid = yield* endedPid;
  const startedAt = yield* DateTime.now;

  const text = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
    pid,
    command: "node test/browser/devLocal.ts",
    startedAt: DateTime.formatIso(startedAt),
    groups,
  });

  yield* fs.makeDirectory(base, { recursive: true });
  yield* fs.writeFileString(lock, text);
});

const startTimeOf = Effect.fnUntraced(function* (pid: number) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const text = yield* spawner.string(
    ChildProcess.make("ps", ["-o", "lstart=", "-p", `${pid}`], {
      detached: false,
      env: { LC_ALL: "C", TZ: "UTC" },
      extendEnv: true,
    }),
  );

  return Array.join(
    Array.filter(String.split(" ")(String.trim(text)), (field) => field !== ""),
    " ",
  );
});

// A process that leads a group of its own and names this checkout in its command line, as the dev sidecar's workerd does.
const groupLeader = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  const repository = yield* path.fromFileUrl(new URL("../../../..", import.meta.url));

  return yield* spawner.spawn(ChildProcess.make("node", ["-e", "setTimeout(() => {}, 60_000)", repository]));
});

// The ways a reading of the process table goes wrong. A Ctrl+C reaches the lock's `ps`, which runs in the command's own
// group, and kills it partway; `ps` can also fail outright, or end having printed nothing.
const badReadings = {
  "is killed partway": "ps -A -o pid= -o ppid= -o pgid= -o lstart= -o args= | head -n 3; kill -INT $$",
  "exits non-zero": "exit 1",
  "prints nothing": "exit 0",
} as const;

// The lock's own spawner, with each of its readings of the whole process table (`ps -A … lstart= …`) numbered from 1.
// `reading` decides per call: a shell script that runs in that reading's place, or the real `ps`, after `before`.
const standInPs = ({
  reading,
  before = () => Effect.void,
}: {
  readonly reading: (call: number) => Option.Option<string>;
  readonly before?: (call: number) => Effect.Effect<void>;
}) =>
  Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.gen(function* () {
      const real = yield* ChildProcessSpawner.ChildProcessSpawner;
      const calls = yield* Ref.make(0);

      return ChildProcessSpawner.make((command) => {
        const isTableReading =
          ChildProcess.isStandardCommand(command) &&
          command.command === "ps" &&
          Array.contains(command.args, "-A") &&
          Array.contains(command.args, "lstart=");

        if (!isTableReading) {
          return real.spawn(command);
        }

        return Effect.gen(function* () {
          const call = yield* Ref.updateAndGet(calls, (n) => n + 1);

          yield* before(call);

          return yield* Option.match(reading(call), {
            onNone: () => real.spawn(command),
            onSome: (script) => real.spawn(ChildProcess.make("sh", ["-c", script], command.options)),
          });
        });
      });
    }),
  );

// Each case that swaps in a stand-in `ps` or captures the console is its own entry point for that service.
const withService =
  <ROut, E2, RIn>(service: Layer.Layer<ROut, E2, RIn>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- each case is its own entry point with its own stand-in ps or console.
    effect.pipe(Effect.provide(service));

const lockText = Effect.fnUntraced(function* (lock: string) {
  const fs = yield* FileSystem.FileSystem;

  return yield* fs.readFileString(lock).pipe(Effect.option);
});

// This test's own process as the holder of a lock: it runs, so a whole reading finds the holder live.
const plantLive = Effect.fnUntraced(function* ({
  base,
  lock,
  groups,
}: {
  readonly base: string;
  readonly lock: string;
  readonly groups: ReadonlyArray<unknown>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const startedAt = yield* DateTime.now;

  const command = yield* spawner.string(
    ChildProcess.make("ps", ["-o", "args=", "-p", `${process.pid}`], { detached: false }),
  );

  const text = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
    pid: process.pid,
    command: String.trim(command),
    startedAt: DateTime.formatIso(startedAt),
    groups,
  });

  yield* fs.makeDirectory(base, { recursive: true });
  yield* fs.writeFileString(lock, text);
});

// A group whose leader has gone and whose one member runs `args`, as the dev sidecar's workerd are after its SIGKILL.
const leaderlessGroup = Effect.fnUntraced(function* (args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const member = Array.join(
    Array.map(args, (arg) => `'${arg}'`),
    " ",
  );

  const leader = yield* spawner.spawn(ChildProcess.make("sh", ["-c", `${member} & exit 0`]));

  yield* leader.exitCode;

  const id: number = leader.pid;

  return id;
});

layer(services, { excludeTestServices: true })("the browser stage lock", (it) => {
  it.effect("records no process group while the run has started none", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { stage, lock } = yield* testStage;
      const held = yield* holdStage({ stage });

      yield* held.recordGroups;
      yield* held.recordGroups;

      const text = yield* fs.readFileString(lock);
      const { groups } = yield* Schema.decodeEffect(LockFile)(text);

      expect(groups).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("leaves running a recorded group whose id now belongs to a process with another start time", () =>
    Effect.gen(function* () {
      const { stage, base, lock } = yield* testStage;
      const other = yield* groupLeader;

      yield* plantEnded({
        base,
        lock,
        groups: [{ id: other.pid, leaderStart: "Thu Jan  1 00:00:00 1970" }],
      });

      const errors = yield* Effect.scoped(holdStage({ stage })).pipe(
        Effect.andThen(TestConsole.errorLines),
        withService(TestConsole.layer),
      );

      const running = yield* exists(other.pid);

      const named = Array.some(
        errors,
        (line) => Predicate.isString(line) && String.includes(`left process group ${other.pid} running`)(line),
      );

      expect(running).toBe(true);
      expect(named).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("leaves running a group that a lock from before start times recorded by its id alone", () =>
    Effect.gen(function* () {
      const { stage, base, lock } = yield* testStage;
      const other = yield* groupLeader;

      yield* plantEnded({ base, lock, groups: [other.pid] });
      yield* Effect.scoped(holdStage({ stage }));

      const running = yield* exists(other.pid);

      expect(running).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("stops a recorded group whose leader has the start time it was recorded with", () =>
    Effect.gen(function* () {
      const { stage, base, lock } = yield* testStage;
      const own = yield* groupLeader;
      const leaderStart = yield* startTimeOf(own.pid);

      yield* plantEnded({ base, lock, groups: [{ id: own.pid, leaderStart }] });
      yield* Effect.scoped(holdStage({ stage }));

      // stopTree waits up to its 5 seconds for the group to go, so it has gone by the time holdStage returns.
      const running = yield* exists(own.pid);

      expect(running).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("removes the screenshots in a folder, and nothing else there", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const folder = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-shots-" });

      yield* Effect.forEach(
        ["390-login.png", "1440-login.png", "notes.png", "390-login.txt"],
        (name) => fs.writeFileString(path.join(folder, name), ""),
        { concurrency: 1 },
      );

      const removed = yield* removeShots(folder);
      const left = yield* fs.readDirectory(folder);

      expect(removed).toBe(2);
      expect(Array.sort(left, String.Order)).toEqual(["390-login.txt", "notes.png"]);
    }).pipe(Effect.scoped),
  );

  it.effect("leaves running a group whose leader has gone and whose processes do not run from this checkout", () =>
    Effect.gen(function* () {
      const { stage, base, lock } = yield* testStage;
      const id = yield* leaderlessGroup(["node", "-e", "setTimeout(() => {}, 60_000)"]);

      yield* plantEnded({ base, lock, groups: [{ id, leaderStart: "Thu Jan  1 00:00:00 1970" }] });
      yield* Effect.scoped(holdStage({ stage }));

      const running = yield* exists(-id);

      expect(running).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("stops a group whose leader has gone and whose processes run from this checkout", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const repository = yield* path.fromFileUrl(new URL("../../../..", import.meta.url));
      const { stage, base, lock } = yield* testStage;
      const id = yield* leaderlessGroup(["node", "-e", "setTimeout(() => {}, 60_000)", repository]);

      yield* plantEnded({ base, lock, groups: [{ id, leaderStart: "Thu Jan  1 00:00:00 1970" }] });
      yield* Effect.scoped(holdStage({ stage }));

      const running = yield* exists(-id);

      expect(running).toBe(false);
    }).pipe(Effect.scoped),
  );

  for (const [how, script] of Record.toEntries(badReadings)) {
    it.effect(`keeps an ended run's record and its group when the reading that would clear them ${how}`, () =>
      Effect.gen(function* () {
        const { stage, base, lock } = yield* testStage;
        const own = yield* groupLeader;
        const leaderStart = yield* startTimeOf(own.pid);

        yield* plantEnded({ base, lock, groups: [{ id: own.pid, leaderStart }] });

        const planted = yield* lockText(lock);

        // The first reading, of this process's command line, is whole; every one after it fails.
        const exit = yield* Effect.scoped(holdStage({ stage })).pipe(
          withService(standInPs({ reading: (call) => (call >= 2 ? Option.some(script) : Option.none()) })),
          Effect.exit,
        );

        const kept = yield* lockText(lock);
        const running = yield* exists(own.pid);

        expect(Exit.isFailure(exit)).toBe(true);
        expect(kept).toEqual(planted);
        expect(running).toBe(true);
      }).pipe(Effect.scoped),
    );

    it.effect(`refuses the stage, and stops nothing of its live holder, when the reading of the holder ${how}`, () =>
      Effect.gen(function* () {
        const { stage, base, lock } = yield* testStage;
        const own = yield* groupLeader;
        const leaderStart = yield* startTimeOf(own.pid);

        yield* plantLive({ base, lock, groups: [{ id: own.pid, leaderStart }] });

        const planted = yield* lockText(lock);

        // Only the reading that judges the holder fails; the ones after it are whole.
        const exit = yield* Effect.scoped(holdStage({ stage })).pipe(
          withService(standInPs({ reading: (call) => (call === 2 ? Option.some(script) : Option.none()) })),
          Effect.exit,
        );

        const kept = yield* lockText(lock);
        const running = yield* exists(own.pid);

        expect(Exit.isFailure(exit)).toBe(true);
        expect(kept).toEqual(planted);
        expect(running).toBe(true);
      }).pipe(Effect.scoped),
    );
  }

  it.effect("leaves the stage to a run that took it over while browser:clean judged it ended", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { stage, base, lock } = yield* testStage;
      const own = yield* groupLeader;
      const leaderStart = yield* startTimeOf(own.pid);
      const taken = '{"taken":"by another run"}';

      yield* plantEnded({ base, lock, groups: [{ id: own.pid, leaderStart }] });

      // Another run replaces the lock while browser:clean reads the process table to judge it.
      yield* cleanStage({ stage }).pipe(
        withService(
          standInPs({
            reading: () => Option.none(),
            before: (call) => (call === 1 ? Effect.ignore(fs.writeFileString(lock, taken)) : Effect.void),
          }),
        ),
      );

      const kept = yield* lockText(lock);
      const running = yield* exists(own.pid);

      expect(kept).toEqual(Option.some(taken));
      expect(running).toBe(true);
    }).pipe(Effect.scoped),
  );

  // Both takers race real file-system calls with nothing to force the losing order, so a takeover that lets both hold
  // fails this only sometimes: 2 of 5 runs against the round 2 code (measured 2026-11-19).
  it.effect("gives an ended lock to one of two runs that take it over at once, and refuses the other", () =>
    Effect.gen(function* () {
      const { stage, base, lock } = yield* testStage;
      const gate = yield* Deferred.make<void>();

      yield* plantEnded({ base, lock, groups: [] });

      const taker = Effect.fnUntraced(function* (settled: Deferred.Deferred<void>) {
        const outcome = yield* holdStage({ stage }).pipe(
          Effect.as("held" as const),
          Effect.catchTag("StageInUse", () => Effect.succeed("refused" as const)),
        );

        yield* Deferred.succeed(settled, undefined);
        yield* Deferred.await(gate);

        return outcome;
      }, Effect.scoped);

      const settledA = yield* Deferred.make<void>();
      const settledB = yield* Deferred.make<void>();
      const a = yield* taker(settledA).pipe(Effect.forkChild);
      const b = yield* taker(settledB).pipe(Effect.forkChild);

      yield* Deferred.await(settledA);
      yield* Deferred.await(settledB);
      yield* Deferred.succeed(gate, undefined);

      const outcomes = yield* Fiber.joinAll([a, b]);

      expect(Array.sort(outcomes, String.Order)).toEqual(["held", "refused"]);
    }).pipe(Effect.scoped),
  );
});
