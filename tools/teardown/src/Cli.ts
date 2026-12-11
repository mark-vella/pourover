import * as Array from "effect/Array";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";

import * as CensusRun from "./CensusRun.ts";
import * as Deleting from "./Deleting.ts";
import * as InterruptOnHangup from "./interruptOnHangup.ts";

/**
 * Builds the `teardown` CLI command tree with `census`, `stage`, `prod`, and `protect` subcommands.
 *
 * `teardown census [--stage <s>] [--profile <name>]` creates, changes or deletes nothing in the account: it only lists
 * and reads, and refuses every task Alchemy asks to run while opening the state store, because each would deploy,
 * upgrade or log in to the store. Alchemy may still refresh the profile's expired logins and write its own files under
 * `~/.alchemy`. It prints every object of these stacks in the account and every state row of this repository's stacks,
 * by stage, and fails when anything is left over: with `--stage`, anything at all on that stage; without it, anything
 * on a stage that must not stand, that no state row accounts for, or of a stack the catalogue does not list. It prints
 * the deletion flag of every PlanetScale database of ours on a stage that stands, as the scan reads it, and fails when
 * one is off, naming `teardown protect`, so the census after any ending of `teardown prod` says whether the guard is
 * on. It also fails when it could not look at everything, and refuses a stage no stack deploys on. The entry chooses
 * the account, the real one through the profile or an in-memory one in tests, and hands it over as a `ReadOnlyAccount`.
 *
 * `teardown stage` and `teardown prod` delete (`Deleting.ts`). Each ends in the same census, through the same
 * read-only account; their deletes run through a `WritingAccount`, which only flags that confirm them open.
 * `teardown protect` turns a database's PlanetScale deletion protection on, and can do nothing else.
 */
const teardownCommand = <E, W>(options: Deleting.DeletingOptions<E, W>) => {
  const census = Command.make(
    "census",
    {
      stage: Flag.String("stage").pipe(
        Flag.optional,
        Flag.withDescription("Check one stage, which must hold nothing; omitted, check every stage"),
      ),
      profile: Flag.String("profile").pipe(
        Flag.optional,
        Flag.withDescription("Alchemy profile whose Cloudflare and PlanetScale logins the scan uses"),
      ),
    },
    Effect.fnUntraced(function* (input) {
      const maybeStage = yield* Option.match(input.stage, {
        onNone: () => Effect.succeedNone,
        onSome: (text) =>
          Effect.asSome(CensusRun.knownOrRefused({ command: "census", stage: text, stacks: options.stacks })),
      });

      const mailZone = yield* CensusRun.checkedMailZone({ notOursSending: options.notOursSending });

      const context = yield* CensusRun.openReadOnly({
        account: options.account({ profile: input.profile }),
        profile: input.profile,
      });

      const report = yield* CensusRun.takeCensus({
        context,
        scope: {
          stacks: options.stacks,
          notOurs: options.notOurs,
          notOursSending: options.notOursSending,
          stage: maybeStage,
          mailZone,
        },
      });

      yield* CensusRun.printLines(CensusRun.reportLines({ report, stage: maybeStage }));

      const problems = CensusRun.censusProblems(report);

      return yield* Array.isReadonlyArrayNonEmpty(problems)
        ? Function.pipe(report, CensusRun.userError(`census: ${Array.join(problems, ", ")}`))
        : Effect.void;
    }, Effect.scoped),
  ).pipe(
    Command.withDescription(
      "List what this repository's stacks hold in the account, by stage, and the PlanetScale deletion protection of each database on a stage that stands. It changes nothing in the account.",
    ),
  );

  return Command.make("teardown", {}, () =>
    Function.pipe(undefined, CensusRun.userError("teardown: name a subcommand, such as census")),
  ).pipe(
    Command.withSubcommands([
      census,
      Deleting.stageCommand(options),
      Deleting.prodCommand(options),
      Deleting.protectCommand(options),
    ]),
    Command.withDescription("Tear down what a deploy brings up, and prove it gone."),
  );
};

// effect/cli's default presenter prints help with Console.log, also after a parse failure (repos/effect/packages/effect/src/cli/CliOutput.ts:377-391, Command.ts:1925-1940, :2231-2237).
// Alchemy's plan and apply lines go through Console.log too (`alchemy/src/Cli/Present.ts:15-35`), so standard output
// carries only the command's own report.
const logToStderr = (current: Console.Console): Console.Console =>
  // oxlint-disable-next-line typescript/no-unsafe-return -- Object.create is typed `any`; the object inherits every Console method from `current`, and only `log` is replaced.
  Object.assign(Object.create(current), { log: (...args: ReadonlyArray<unknown>) => current.error(...args) });

/**
 * Runs the teardown CLI as a Node process over options built in the run's scope.
 *
 * Uses NodeRuntime's exit code handling and converts a closed terminal's SIGHUP into interruption, just as Ctrl-C does.
 * Every entry runs through this or {@link runTeardown}.
 */
export const runTeardownWith = <E, W, ES>(
  setup: Effect.Effect<Deleting.DeletingOptions<E, W>, ES, Scope.Scope | NodeServices.NodeServices>,
) =>
  setup.pipe(
    Effect.flatMap((options) => Command.run(teardownCommand(options), { version: "0.0.0" })),
    Effect.scoped,
    Effect.updateService(Console.Console, logToStderr),
    InterruptOnHangup.interruptOnHangup,
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );

/** Runs {@link runTeardownWith} over options known up front. */
export const runTeardown = <E, W>(options: Deleting.DeletingOptions<E, W>) => runTeardownWith(Effect.succeed(options));
