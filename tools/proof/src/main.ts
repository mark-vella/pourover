import * as Argument from "effect/cli/Argument";
import * as CliError from "effect/cli/CliError";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Console from "effect/Console";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";

import { worktreeRoot } from "./Git.ts";
import { defaultTimings, heavyRunLockPath } from "./HeavyRunLock.ts";
import { interruptOnHangup } from "./interruptOnHangup.ts";
import { localSuites, runLocal } from "./LocalRun.ts";
import { pushedRefs, verifyCommits } from "./LocalVerify.ts";
import * as Messages from "./messages.ts";
import { checkPlan, writePlanView } from "./PlanReport.ts";
import { ProofPostgres } from "./ProofPostgres.ts";
import { runFullScenariosOnTag } from "./TagScenarios.ts";

const userError =
  <E>(message: (error: E) => string) =>
  (error: E) =>
    Effect.fail(CliError.UserError.make({ cause: error, userMessage: message(error) }));

const run = Command.make(
  "run",
  {
    level: Argument.Literals("level", ["local"]),
    record: Flag.Boolean("record").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Also write a run record into docs/proof/runs and refresh docs/proof/plan.md, to commit"),
    ),
  },
  Effect.fnUntraced(function* (options) {
    const root = yield* worktreeRoot().pipe(Effect.catchTag("GitCommandFailed", userError(Messages.gitFailed)));
    const lockFile = yield* heavyRunLockPath();

    yield* runLocal({
      root,
      suites: localSuites,
      lockFile,
      timings: defaultTimings,
      record: options.record,
    }).pipe(
      Effect.scoped,
      Effect.catchTags({
        DirtyTree: userError(Messages.dirtyTree),
        DockerUnavailable: userError(Messages.dockerUnavailable),
        GitCommandFailed: userError(Messages.gitFailed),
        HeadUnlogged: userError(Messages.headUnlogged),
        PostgresNotStarted: userError(Messages.postgresNotStarted),
        SuiteCannotRun: userError(Messages.suiteCannotRun),
        SuiteFailed: userError(Messages.suiteFailed),
        TreeMoved: userError(Messages.treeMoved),
      }),
    );
  }),
).pipe(
  Command.withDescription("Run the level's suites on a clean commit, and write its receipt when every test passed."),
);

const verify = Command.make(
  "verify",
  {
    pushed: Flag.Boolean("pushed").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Check the commits in git's pre-push lines on stdin instead of HEAD"),
    ),
    remote: Flag.String("remote").pipe(
      Flag.withDefault(""),
      Flag.withDescription(
        "The remote name or URL git pushes to; only a commit that is already one of its tips needs no receipt",
      ),
    ),
  },
  Effect.fnUntraced(function* (options) {
    const root = yield* worktreeRoot().pipe(Effect.catchTag("GitCommandFailed", userError(Messages.gitFailed)));
    const stdio = yield* Stdio.Stdio;

    const input = yield* options.pushed ? stdio.stdin.pipe(Stream.decodeText(), Stream.mkString) : Effect.succeed("");
    const { commits, held, refs } = options.pushed ? pushedRefs(input) : { commits: ["HEAD"], held: [], refs: [] };

    const coverage = yield* verifyCommits({ root, commits, remote: options.remote, held, refs }).pipe(
      Effect.catchTags({
        ReceiptMissing: userError(Messages.receiptMissing),
        GitCommandFailed: userError(Messages.gitFailed),
      }),
    );

    yield* Console.error(Messages.covered(coverage));
  }),
).pipe(Command.withDescription(`Refuse a commit with no passing local run. ${Messages.runAgain}`));

const scenariosOnTag = Command.make(
  "scenarios-on-tag",
  {},
  Effect.fnUntraced(function* () {
    const root = yield* worktreeRoot().pipe(Effect.catchTag("GitCommandFailed", userError(Messages.gitFailed)));
    const stdio = yield* Stdio.Stdio;
    const input = yield* stdio.stdin.pipe(Stream.decodeText(), Stream.mkString);

    const lockFile = yield* heavyRunLockPath();

    yield* runFullScenariosOnTag({ root, input, lockFile, timings: defaultTimings }).pipe(
      Effect.scoped,
      Effect.catchTags({
        FullScenariosFailed: userError(Messages.fullScenariosFailed),
        GitCommandFailed: userError(Messages.gitFailed),
        TagNotAtHead: userError(Messages.tagNotAtHead),
        TagTreeDirty: userError(Messages.tagTreeDirty),
      }),
    );
  }),
).pipe(
  Command.withDescription(
    "Read git's pre-push lines on stdin, and when they push a tag, run pnpm test:scenarios:full and fail when it fails.",
  ),
);

const planCheck = Command.make(
  "check",
  {},
  Effect.fnUntraced(function* () {
    const root = yield* worktreeRoot().pipe(Effect.catchTag("GitCommandFailed", userError(Messages.gitFailed)));

    yield* checkPlan({ root }).pipe(
      Effect.catchTags({
        PlanBroken: userError(Messages.planBroken),
        GitCommandFailed: userError(Messages.gitFailed),
      }),
    );
  }),
).pipe(
  Command.withDescription(
    "Fail on a plan cell that names a missing test, a test file of a covered area no cell cites, a test file no area owns or two areas own, an empty reason, a record that does not decode or is not of this history, or a stale view.",
  ),
);

const planWrite = Command.make(
  "write",
  {},
  Effect.fnUntraced(function* () {
    const root = yield* worktreeRoot().pipe(Effect.catchTag("GitCommandFailed", userError(Messages.gitFailed)));

    yield* writePlanView({ root });
  }),
).pipe(Command.withDescription("Write docs/proof/plan.md from tools/proof/src/ProofPlan.ts and the run records."));

const plan = Command.make("plan").pipe(
  Command.withSubcommands([planCheck, planWrite]),
  Command.withDescription("The proof plan: which test proves each promise at each level."),
);

const proof = Command.make("proof").pipe(
  Command.withSubcommands([run, verify, scenariosOnTag, plan]),
  Command.withDescription("The local test gate: run the long suites once per commit, and check their receipt at push."),
);

// effect/cli's default presenter prints help with Console.log, also after a parse failure (repos/effect/packages/effect/src/cli/CliOutput.ts:377-391, Command.ts:1925-1940, :2231-2237).
const logToStderr = (current: Console.Console): Console.Console =>
  // oxlint-disable-next-line typescript/no-unsafe-return -- Object.create is typed `any`; the object inherits every Console method from `current`, and only `log` is replaced.
  Object.assign(Object.create(current), { log: (...args: ReadonlyArray<unknown>) => current.error(...args) });

Command.run(proof, { version: "0.0.0" }).pipe(
  Effect.updateService(Console.Console, logToStderr),
  interruptOnHangup,
  Effect.provide([
    ProofPostgres.layer.pipe(Layer.provideMerge(NodeServices.layer)),
    SecureRandom.layerWebCrypto,
    Digest.layerWebCrypto,
  ]),
  NodeRuntime.runMain,
);
