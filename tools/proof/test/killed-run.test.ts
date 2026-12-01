import * as Array from "effect/Array";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { LockHolder } from "../src/HeavyRunLock.ts";
import { makeRepo } from "./support/gitRepo.ts";
import { isAlive, killGroup, signal } from "./support/processes.ts";

// Starts a local run in its own Node process (support/runSleeper.ts) and keeps every line it prints to stderr. Its
// temporary folder goes under the lock's folder, which the test removes, also when SIGKILL stops its own finalizer.
const startRun = Effect.fnUntraced(function* (
  root: string,
  lockFile: string,
  pidFile: string,
  stubborn: ReadonlyArray<string> = [],
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  const script = yield* path.fromFileUrl(new URL("./support/runSleeper.ts", import.meta.url));

  const handle = yield* spawner.spawn(
    ChildProcess.make("node", [script, root, lockFile, pidFile, "200", ...stubborn], {
      env: { TMPDIR: path.dirname(lockFile) },
      extendEnv: true,
    }),
  );

  const lines = yield* Ref.make<ReadonlyArray<string>>([]);

  yield* handle.stderr.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach((line) => Ref.update(lines, Array.append(line))),
    Effect.forkScoped,
  );

  const printed = (text: string) =>
    Effect.map(
      Ref.get(lines),
      Array.some((line) => String.includes(text)(line)),
    );

  return { handle, printed };
});

// Readiness waits: every 50 ms, for at most 20 seconds.
const ready = { schedule: Schedule.spaced(Duration.millis(50)), times: 400 };

// Waits for the suite to write its process id, which is also its process group, and kills that group after the test.
const suiteOf = Effect.fnUntraced(function* (pidFile: string) {
  const fs = yield* FileSystem.FileSystem;

  const text = yield* fs.readFileString(pidFile).pipe(
    Effect.filterOrFail((found) => String.trim(found) !== ""),
    Effect.retry(ready),
  );

  const group = Number(String.trim(text));

  yield* Effect.addFinalizer(() => killGroup(group));

  return group;
});

const decodeHolder = Schema.decodeUnknownEffect(Schema.fromJsonString(LockHolder));

// Waits until the lock records the suite's process group, which the runner writes just after it starts the suite, so a
// signal sent now finds the run as it is while a suite runs.
const recorded = Effect.fnUntraced(function* (lockFile: string, group: number) {
  const fs = yield* FileSystem.FileSystem;

  yield* fs.readFileString(lockFile).pipe(
    Effect.flatMap(decodeHolder),
    Effect.filterOrFail((holder) => holder.group === group),
    Effect.retry(ready),
  );
});

const services = Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto, Digest.layerWebCrypto);

describe("a local run that is killed", () => {
  it.layer(services, { excludeTestServices: true })((live) => {
    live.effect(
      "stops its suite and releases the lock when its terminal hangs up",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { root } = yield* makeRepo({ "a.txt": "1\n" });
          const state = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-killed-" });
          const lockFile = path.join(state, "heavy-run.lock");
          const run = yield* startRun(root, lockFile, path.join(state, "suite.pid"));
          const suite = yield* suiteOf(path.join(state, "suite.pid"));

          yield* run.handle.kill({ killSignal: "SIGHUP" });

          const suiteAlive = yield* isAlive(-suite);
          const lockLeft = yield* fs.exists(lockFile);

          // Node may deliver the child's last stderr data after its exit event.
          const namedCleanup = yield* run.printed("rm -rf apps/infra/.alchemy/state/*/test_").pipe(
            Effect.filterOrFail((found) => found),
            Effect.retry(ready),
            Effect.orElseSucceed(() => false),
          );

          expect({ suiteAlive, lockLeft, namedCleanup }).toEqual({
            suiteAlive: false,
            lockLeft: false,
            namedCleanup: true,
          });
        }).pipe(Effect.scoped),
      30_000,
    );

    // A closed terminal sends SIGHUP after a Ctrl-C (SIGINT), a tool's SIGTERM or a first SIGHUP has begun the stop.
    const firstSignals: ReadonlyArray<NodeJS.Signals> = ["SIGHUP", "SIGINT", "SIGTERM"];

    for (const first of firstSignals) {
      live.effect(
        `stops its suite and releases the lock when its terminal hangs up while it stops after ${first}`,
        () =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const { root } = yield* makeRepo({ "a.txt": "1\n" });
            const state = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-killed-" });
            const lockFile = path.join(state, "heavy-run.lock");
            const marker = path.join(state, "stopping");
            const run = yield* startRun(root, lockFile, path.join(state, "suite.pid"), ["stubborn", marker]);
            const suite = yield* suiteOf(path.join(state, "suite.pid"));

            yield* signal(run.handle.pid, first);

            // SIGTERM has reached the suite, so the run is stopping; it sends SIGKILL after the suite's stop limit.
            yield* fs.exists(marker).pipe(
              Effect.filterOrFail((found) => found),
              Effect.retry(ready),
            );

            yield* signal(run.handle.pid, "SIGHUP");
            yield* run.handle.exitCode.pipe(Effect.ignore);

            const suiteAlive = yield* isAlive(-suite);
            const lockLeft = yield* fs.exists(lockFile);

            expect({ suiteAlive, lockLeft }).toEqual({ suiteAlive: false, lockLeft: false });
          }).pipe(Effect.scoped),
        30_000,
      );
    }

    live.effect(
      "keeps a second run waiting while the suite of a run killed with SIGKILL is still running",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { root } = yield* makeRepo({ "a.txt": "1\n" });
          const state = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-killed-" });
          const lockFile = path.join(state, "heavy-run.lock");
          const first = yield* startRun(root, lockFile, path.join(state, "first.pid"));
          const orphan = yield* suiteOf(path.join(state, "first.pid"));

          yield* recorded(lockFile, orphan);
          yield* first.handle.kill({ killSignal: "SIGKILL" });

          const orphanAlive = yield* isAlive(-orphan);
          const second = yield* startRun(root, lockFile, path.join(state, "second.pid"));

          const waited = yield* second.printed("proof: waiting for").pipe(
            Effect.filterOrFail((found) => found),
            Effect.retry(ready),
            Effect.orElseSucceed(() => false),
          );

          // Holds the window open: five times the stale limit, at the second's 50 ms poll, after it began to wait. A
          // lock judged by its age and its runner alone would be taken over within it.
          // oxlint-disable-next-line no-restricted-properties -- the second run is a real child process judging the lock by its wall-clock age, so the window must pass in real time; a listed departure (root AGENTS.md, "Waits in workerd, browser and deployed tests").
          yield* Effect.sleep(Duration.seconds(1));

          const startedBeside = yield* fs.exists(path.join(state, "second.pid"));

          yield* killGroup(orphan);
          yield* suiteOf(path.join(state, "second.pid"));

          const tookOver = yield* second.printed("proof: taking over");

          yield* second.handle.kill({ killSignal: "SIGINT" });

          expect({ orphanAlive, waited, startedBeside, tookOver }).toEqual({
            orphanAlive: true,
            waited: true,
            startedBeside: false,
            tookOver: true,
          });
        }).pipe(Effect.scoped),
      30_000,
    );
  });
});
