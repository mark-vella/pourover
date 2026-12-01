import * as Array from "effect/Array";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stdio from "effect/Stdio";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";

import { interruptOnHangup } from "../../src/interruptOnHangup.ts";
import { stageOf } from "../../src/LocalRun.ts";
import { ProofPostgres, dockerDeadlines } from "../../src/ProofPostgres.ts";

// The run's Postgres start-up alone, wired as main.ts wires it: it checks Docker, starts the server, runs one command
// with both URLs in its environment, and removes the server when the command ends or the process is interrupted.
// Arguments: the command and its arguments. The stage is a new one of its own, as a proof run makes, so two at once
// never share a container; PROOF_TEST_STAGE names one instead, for a test that looks for its container by name.
// PROOF_TEST_DOCKER_DEADLINE, when set, bounds every Docker step instead of the run's own deadlines, so a test of a
// Docker that never answers ends in seconds.
const program = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const postgres = yield* ProofPostgres;
  const [command = "true", ...args] = yield* stdio.args;
  const named = yield* Config.String("PROOF_TEST_STAGE").pipe(Config.option);
  const stage = yield* Option.match(named, { onNone: stageOf, onSome: Effect.succeed });

  yield* postgres.check;

  const started = yield* postgres.start({ stage, variables: postgres.variables });

  yield* Console.error(`postgres: ${started.container} on 127.0.0.1:${started.port}, image ${started.image}`);

  const exitCode = yield* Effect.flatMap(
    spawner.spawn(
      ChildProcess.make(command, args, {
        env: started.urls,
        extendEnv: true,
        stdin: "ignore",
        stdout: "inherit",
        stderr: "inherit",
      }),
    ),
    (handle) => handle.exitCode,
  );

  yield* Console.error(`postgres: ${Array.join([command, ...args], " ")} exited ${exitCode}`);

  return exitCode;
});

const postgresLayer = Layer.unwrap(
  Effect.map(Config.Duration("PROOF_TEST_DOCKER_DEADLINE").pipe(Config.option), (deadline) =>
    ProofPostgres.layerWith(
      Option.match(deadline, {
        onNone: () => dockerDeadlines,
        onSome: (bound) => ({ answer: bound, pull: bound, make: bound, remove: bound, progress: Duration.seconds(1) }),
      }),
    ),
  ),
);

program.pipe(
  Effect.scoped,
  Effect.flatMap((code) => (code === 0 ? Effect.void : Effect.fail(`exit ${code}`))),
  interruptOnHangup,
  Effect.provide([postgresLayer.pipe(Layer.provideMerge(NodeServices.layer)), SecureRandom.layerWebCrypto]),
  // oxlint-disable-next-line pourover-effect-tests/no-manual-effect-runtime-in-tests -- a separate Node process that the Docker test and the signal proofs start and signal, as runSleeper.ts is.
  NodeRuntime.runMain,
);
