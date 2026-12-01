import * as Array from "effect/Array";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";

import {
  censusProblems,
  checkedMailZone,
  knownOrRefused,
  openReadOnly,
  printLines,
  reportLines,
  takeCensus,
  userError,
} from "./CensusRun.ts";
import { type DeletingOptions, prodCommand, protectCommand, stageCommand } from "./Deleting.ts";
import { interruptOnHangup } from "./interruptOnHangup.ts";

/**
 * `teardown census [--stage <s>] [--profile <name>]`. It creates, changes or deletes nothing in the account: it only
 * lists and reads, and refuses every task Alchemy asks to run while opening the state store, because each would deploy,
 * upgrade or log in to the store. Alchemy may still refresh the profile's expired logins and write its own files under
 * `~/.alchemy`. It prints every object of these stacks in the account and every state row of this repository's stacks,
 * by stage, and fails when anything is left over: with `--stage`, anything at all on that stage; without it, anything
 * on a stage that must not stand, that no state row accounts for, or of a stack the catalogue does not list. It prints
 * the deletion flag of every PlanetScale database of ours on a stage that stands, as the scan reads it, and fails when
 * one is off, naming `teardown protect`, so the census after any ending of `teardown prod` says whether the guard is on.
 * It also fails when it could not look at everything, and refuses a stage no stack deploys on. The entry chooses the account,
 * the real one through the profile or an in-memory one in tests, and hands it over as a `ReadOnlyAccount`.
 *
 * `teardown stage` and `teardown prod` delete (`Deleting.ts`). Each ends in the same census, through the same
 * read-only account; their deletes run through a `WritingAccount`, which only flags that confirm them open.
 * `teardown protect` turns a database's PlanetScale deletion protection on, and can do nothing else.
 */
const teardownCommand = <E, W>(options: DeletingOptions<E, W>) => {
  const { stacks, notOurs, notOursSending, account } = options;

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
    Effect.fnUntraced(function* ({ stage: given, profile }) {
      const stage = yield* Option.match(given, {
        onNone: () => Effect.succeedNone,
        onSome: (text) => Effect.asSome(knownOrRefused({ command: "census", stage: text, stacks })),
      });

      const mailZone = yield* checkedMailZone({ notOursSending });
      const context = yield* openReadOnly({ account: account({ profile }), profile });
      const report = yield* takeCensus({ context, scope: { stacks, notOurs, notOursSending, stage, mailZone } });

      yield* printLines(reportLines({ report, stage }));

      const problems = censusProblems(report);

      return yield* Array.isReadonlyArrayNonEmpty(problems)
        ? userError(`census: ${Array.join(problems, ", ")}`)(report)
        : Effect.void;
    }, Effect.scoped),
  ).pipe(
    Command.withDescription(
      "List what this repository's stacks hold in the account, by stage, and the PlanetScale deletion protection of each database on a stage that stands. It changes nothing in the account.",
    ),
  );

  return Command.make("teardown", {}, () => userError("teardown: name a subcommand, such as census")(undefined)).pipe(
    Command.withSubcommands([census, stageCommand(options), prodCommand(options), protectCommand(options)]),
    Command.withDescription("Tear down what a deploy brings up, and prove it gone."),
  );
};

// effect/cli's default presenter prints help with Console.log, also after a parse failure (repos/effect/packages/effect/src/cli/CliOutput.ts:377-391, Command.ts:1917-1932, :2223-2229).
// Alchemy's plan and apply lines go through Console.log too (`alchemy/src/Cli/Present.ts:15-35`), so standard output
// carries only the command's own report.
const logToStderr = (current: Console.Console): Console.Console =>
  // oxlint-disable-next-line typescript/no-unsafe-return -- Object.create is typed `any`; the object inherits every Console method from `current`, and only `log` is replaced.
  Object.assign(Object.create(current), { log: (...args: ReadonlyArray<unknown>) => current.error(...args) });

/**
 * Runs the command as a Node process, so its exit code is NodeRuntime's own, over the options `setup` builds in the
 * run's scope. A closed terminal's SIGHUP interrupts it as Ctrl-C does. Every entry runs through this or
 * {@link runTeardown}.
 */
export const runTeardownWith = <E, W, ES>(
  setup: Effect.Effect<DeletingOptions<E, W>, ES, Scope.Scope | NodeServices.NodeServices>,
) =>
  Effect.scoped(Effect.flatMap(setup, (options) => Command.run(teardownCommand(options), { version: "0.0.0" }))).pipe(
    Effect.updateService(Console.Console, logToStderr),
    interruptOnHangup,
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );

/** {@link runTeardownWith} over options known up front. */
export const runTeardown = <E, W>(options: DeletingOptions<E, W>) => runTeardownWith(Effect.succeed(options));
