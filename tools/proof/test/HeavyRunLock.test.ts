import * as Array from "effect/Array";
import * as Console from "effect/Console";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { LockHolder, holdHeavyRunLock } from "../src/HeavyRunLock.ts";

// Starts a separate Node process that holds the lock for hold milliseconds, or until release when hold is "stdin", and
// prints "<label> acquired|releasing <epoch ms>".
const startHolder = Effect.fnUntraced(function* (
  file: string,
  label: string,
  hold: number | "stdin",
  staleAfterMs = 30_000,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  const script = yield* path.fromFileUrl(new URL("./support/holdLock.ts", import.meta.url));

  return yield* spawner.spawn(ChildProcess.make("node", [script, file, label, `${hold}`, `${staleAfterMs}`]));
});

// Ends a holder's stdin, which releases a holder started with hold "stdin".
const release = (holder: ChildProcessSpawner.ChildProcessHandle) => Stream.run(Stream.empty, holder.stdin);

// Until the waiter says it waits, or ends because it never waited, so a broken lock fails the assertions, not the timeout.
const waitedOrEnded = (waiting: Deferred.Deferred<void>, waiter: ChildProcessSpawner.ChildProcessHandle) =>
  Effect.raceFirst(Deferred.await(waiting), Effect.asVoid(waiter.exitCode));

// Reads a holder's stderr to the end, completing waiting when it prints that it waits for another run.
const collectErrors = (holder: ChildProcessSpawner.ChildProcessHandle, waiting: Deferred.Deferred<void>) =>
  holder.stderr.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.tap((line) =>
      String.startsWith("proof: waiting for")(line) ? Deferred.succeed(waiting, undefined) : Effect.void,
    ),
    Stream.runCollect,
    Effect.map(Array.join("\n")),
    Effect.forkScoped,
  );

// Reads a holder's stdout to the end, completing acquired when it prints its "acquired" line.
const collectLines = (holder: ChildProcessSpawner.ChildProcessHandle, acquired: Deferred.Deferred<void>) =>
  holder.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.tap((line) => (String.includes(" acquired ")(line) ? Deferred.succeed(acquired, undefined) : Effect.void)),
    Stream.runCollect,
    Effect.forkScoped,
  );

const timeOf = (lines: ReadonlyArray<string>, event: string) =>
  Function.pipe(
    Array.findFirst(lines, (line) => String.startsWith(event)(line)),
    Option.flatMap((line) => Array.get(String.split(" ")(line), 2)),
    Option.map(Number),
    Option.getOrElse(() => Number.NaN),
  );

const encodeHolder = Schema.encodeEffect(Schema.fromJsonString(LockHolder));

const longAgo = DateTime.toDate(DateTime.makeUnsafe("2026-01-01T00:00:00Z"));

// The real clock and no test services: the lock and the runs wait on real time.
const services = Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto);

describe("the heavy-run lock", () => {
  it.layer(services, { excludeTestServices: true })((live) => {
    live.effect(
      "makes a second process wait until the first one releases it",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const state = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-lock-" });
          const file = path.join(state, "heavy-run.lock");
          const firstHolds = yield* Deferred.make<void>();
          const secondWaits = yield* Deferred.make<void>();

          const first = yield* startHolder(file, "first", "stdin");
          const firstLines = yield* collectLines(first, firstHolds);

          yield* Deferred.await(firstHolds);

          const second = yield* startHolder(file, "second", 0);
          const secondStderr = yield* collectErrors(second, secondWaits);

          // The first holds until the second says it waits, however long the second takes to start.
          yield* waitedOrEnded(secondWaits, second);
          yield* release(first);

          const [secondLines, exitCodes] = yield* Effect.all(
            [
              second.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.runCollect),
              Effect.all([first.exitCode, second.exitCode], { concurrency: 1 }),
            ],
            { concurrency: "unbounded" },
          );

          const secondErrors = yield* Fiber.join(secondStderr);
          const lines = yield* Fiber.join(firstLines);
          const lockLeft = yield* fs.exists(file);

          expect(exitCodes).toEqual([0, 0]);
          expect(secondErrors).toContain("waiting for the run in first at first");
          expect(timeOf(secondLines, "second acquired")).toBeGreaterThanOrEqual(timeOf(lines, "first releasing"));
          expect(lockLeft).toBe(false);
        }),
      30_000,
    );

    live.effect(
      "never takes over the lock of a holder that is still running, however old its file is",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const state = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-lock-" });
          const file = path.join(state, "heavy-run.lock");
          const firstHolds = yield* Deferred.make<void>();
          const secondWaits = yield* Deferred.make<void>();

          const first = yield* startHolder(file, "first", "stdin", 200);
          const firstLines = yield* collectLines(first, firstHolds);

          yield* Deferred.await(firstHolds);

          // As after a suspend: the file is far older than the stale limit while its holder runs on.
          yield* fs.utimes(file, longAgo, longAgo);

          const second = yield* startHolder(file, "second", 0, 200);
          const secondStderr = yield* collectErrors(second, secondWaits);

          // The second judges the old file at its first attempt; the hold then spans many of its polls before release.
          yield* waitedOrEnded(secondWaits, second);
          // oxlint-disable-next-line no-restricted-properties -- the waiting run is a real child process polling a lock file by wall-clock age, which a TestClock does not drive; a listed departure (root AGENTS.md, "Waits in workerd, browser and deployed tests").
          yield* Effect.sleep(Duration.seconds(1));
          yield* release(first);

          const [secondLines, exitCodes] = yield* Effect.all(
            [
              second.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.runCollect),
              Effect.all([first.exitCode, second.exitCode], { concurrency: 1 }),
            ],
            { concurrency: "unbounded" },
          );

          const secondErrors = yield* Fiber.join(secondStderr);
          const lines = yield* Fiber.join(firstLines);

          expect(exitCodes).toEqual([0, 0]);
          expect(secondErrors).toContain("waiting for the run in first at first");
          expect(secondErrors).not.toContain("taking over");
          expect(timeOf(secondLines, "second acquired")).toBeGreaterThanOrEqual(timeOf(lines, "first releasing"));
        }),
      30_000,
    );

    live.effect("takes over a lock whose holder has ended", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const state = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-lock-" });
        const file = path.join(state, "heavy-run.lock");
        const ended = yield* spawner.spawn(ChildProcess.make("true", []));

        yield* ended.exitCode;

        const now = yield* DateTime.now;
        const text = yield* encodeHolder({ token: "t", root: "gone", commit: "gone", startedAt: now, pid: ended.pid });

        yield* fs.writeFileString(file, text);
        yield* fs.utimes(file, longAgo, longAgo);

        yield* Effect.scoped(
          holdHeavyRunLock({
            file,
            root: "here",
            commit: "here",
            timings: { staleAfter: Duration.seconds(5), poll: Duration.millis(50) },
          }),
        ).pipe(Effect.timeout(Duration.seconds(5)));

        const lockLeft = yield* fs.exists(file);
        const entries = yield* fs.readDirectory(state);

        expect(lockLeft).toBe(false);
        expect(entries).toEqual([]);
      }),
    );

    live.effect(
      "lets only one of two waiters take over a dead lock, so they never hold it at once",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const state = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-lock-" });
          const file = path.join(state, "heavy-run.lock");

          yield* fs.writeFileString(file, "left by a run that was killed");
          yield* fs.utimes(file, longAgo, longAgo);

          const results = yield* Effect.forEach(
            ["a", "b"],
            (label) =>
              Effect.gen(function* () {
                const holder = yield* startHolder(file, label, 300, 200);

                const [lines, exitCode] = yield* Effect.all(
                  [holder.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.runCollect), holder.exitCode],
                  { concurrency: "unbounded" },
                );

                return { exitCode, from: timeOf(lines, `${label} acquired`), to: timeOf(lines, `${label} releasing`) };
              }),
            { concurrency: "unbounded" },
          );

          const ordered = Array.sort(
            results,
            Order.mapInput(Order.Number, (result: { readonly from: number }) => result.from),
          );

          const overlaps = Array.filter(
            Array.zip(ordered, Array.drop(ordered, 1)),
            ([earlier, later]) => later.from < earlier.to,
          );

          expect(Array.map(results, (result) => result.exitCode)).toEqual([0, 0]);
          expect(overlaps).toEqual([]);
        }),
      30_000,
    );

    live.effect("lets Ctrl-C stop a run that is waiting, and leaves the holder's lock alone", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const state = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-lock-" });
        const file = path.join(state, "heavy-run.lock");
        const timings = { staleAfter: Duration.seconds(30), poll: Duration.millis(50) };
        const waiting = yield* Deferred.make<void>();
        const console = yield* Console.Console;

        // The waiter's console completes waiting when it prints its waiting line, so the interrupt lands in the wait.
        const watched: Console.Console = Object.assign(Object.create(console), {
          error: (...args: ReadonlyArray<unknown>) => {
            if (Array.some(args, (arg) => Predicate.isString(arg) && String.startsWith("proof: waiting for")(arg))) {
              Deferred.doneUnsafe(waiting, Effect.void);
            }

            console.error(...args);
          },
        });

        yield* holdHeavyRunLock({ file, root: "holder", commit: "holder", timings });

        const waiter = yield* holdHeavyRunLock({ file, root: "waiter", commit: "waiter", timings }).pipe(
          Effect.scoped,
          Effect.provideService(Console.Console, watched),
          Effect.forkChild,
        );

        yield* Deferred.await(waiting);

        const stopped = yield* Fiber.interrupt(waiter).pipe(Effect.timeout(Duration.seconds(2)), Effect.option);
        const holder = yield* fs.readFileString(file);

        expect(Option.isSome(stopped)).toBe(true);
        expect(holder).toContain('"root":"holder"');
      }).pipe(Effect.scoped),
    );
  });
});
