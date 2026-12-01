import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Stdio from "effect/Stdio";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";

import { interruptOnHangup } from "../../src/interruptOnHangup.ts";
import { runLocal } from "../../src/LocalRun.ts";
import { noPostgres } from "./fakePostgres.ts";

// The suite writes its process id, which is also its process group, and sleeps. A stubborn suite also writes a marker
// file when SIGTERM reaches it, and keeps running until SIGKILL.
const sleeper = 'echo $$ > "$0"; exec sleep 120';

const stubborn = 'trap \'echo stopping > "$1"\' TERM; echo $$ > "$0"; while :; do sleep 1; done';

// A local run, wired as main.ts wires it, whose one suite is the sleeper or the stubborn one.
// Arguments: repository root, lock file, process id file, stale limit in milliseconds, and "stubborn" with the marker
// file it writes.
const program = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio;
  const [root = "", lockFile = "", pidFile = "", staleAfter = "30000", mode = "", marker = ""] = yield* stdio.args;

  yield* Effect.scoped(
    runLocal({
      root,
      lockFile,
      timings: { staleAfter: Duration.millis(Number(staleAfter)), poll: Duration.millis(50) },
      record: false,
      suites: [
        {
          name: "sleeper",
          level: "check",
          runtime: "node",
          command: "sh",
          args: ["-c", mode === "stubborn" ? stubborn : sleeper, pidFile, marker],
          report: "exit",
          stopWithin: Duration.seconds(5),
          requires: [],
          setup: "",
        },
      ],
    }),
  );
});

program.pipe(
  interruptOnHangup,
  Effect.provide([NodeServices.layer, SecureRandom.layerWebCrypto, Digest.layerWebCrypto, noPostgres]),
  // oxlint-disable-next-line pourover-effect-tests/no-manual-effect-runtime-in-tests -- the killed-run test needs a separate Node process to signal, and this is its entry point.
  NodeRuntime.runMain,
);
