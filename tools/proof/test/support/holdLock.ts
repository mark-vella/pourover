import * as Console from "effect/Console";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";

import { holdHeavyRunLock } from "../../src/HeavyRunLock.ts";

// One process that takes the heavy-run lock, holds it, and prints when it got and gave it back.
// Arguments: lock file, label, hold and stale limit in milliseconds. A hold of "stdin" holds until the test closes this
// process's stdin, so a test can release it after what it waits for has happened, at any load.
const program = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio;
  const [file = "", label = "", hold = "0", staleAfter = "30000"] = yield* stdio.args;
  const timings = { staleAfter: Duration.millis(Number(staleAfter)), poll: Duration.millis(50) };

  yield* Effect.scoped(
    Effect.gen(function* () {
      yield* holdHeavyRunLock({ file, root: label, commit: label, timings });
      const acquired = yield* DateTime.now;

      yield* Console.log(`${label} acquired ${DateTime.toEpochMillis(acquired)}`);
      // oxlint-disable-next-line no-restricted-properties -- a real runner process holds the heavy-run lock for a wall-clock time, which the other runner judges by the lock's age; a TestClock does not drive another process (root AGENTS.md, "Waits in workerd, browser and deployed tests").
      yield* hold === "stdin" ? Stream.runDrain(stdio.stdin) : Effect.sleep(Duration.millis(Number(hold)));

      const releasing = yield* DateTime.now;

      yield* Console.log(`${label} releasing ${DateTime.toEpochMillis(releasing)}`);
    }),
  );
});

// oxlint-disable-next-line pourover-effect-tests/no-manual-effect-runtime-in-tests -- the lock test needs a second Node process, and this is its entry point.
program.pipe(Effect.provide([NodeServices.layer, SecureRandom.layerWebCrypto]), NodeRuntime.runMain);
