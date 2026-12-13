import type { State } from "alchemy/State";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as CliError from "effect/cli/CliError";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";

import type * as AccountListing from "./AccountListing.ts";
import * as Census from "./Census.ts";
import * as CensusRun from "./CensusRun.ts";
import * as DatabaseProtection from "./DatabaseProtection.ts";
import * as DeletionModule from "./Deletion.ts";
import * as DestroyerModule from "./Destroyer.ts";
import type * as ReadOnly from "./ReadOnly.ts";
import * as TeardownChecks from "./TeardownChecks.ts";

type ProfileOption = { readonly profile: Option.Option<string> };

type StackResult = { readonly stack: string; readonly outcome: DestroyerModule.StackOutcome };

type CensusScopeWithoutStage = CensusRun.Catalogue & { readonly mailZone: Option.Option<string> };

/** What the deleting commands need beyond the census: the production stage, and the accounts they write through. */
export type DeletingOptions<E, W> = CensusRun.Catalogue & {
  readonly production: TeardownChecks.Production;
  readonly account: (options: ProfileOption) => ReadOnly.ReadOnlyAccount<AccountListing.AccountListing | State, E>;
  /** The account the deletes run through. Only a {@link DeletionModule.Deletion} the flags confirmed opens it. */
  readonly writer: (options: {
    readonly profile: Option.Option<string>;
    readonly deletion: DeletionModule.Deletion;
  }) => DeletionModule.WritingAccount<DestroyerModule.Destroyer, W>;
  /** What `teardown protect` turns PlanetScale's deletion protection on through. It can only turn it on. */
  readonly guard: (options: ProfileOption) => Layer.Layer<DatabaseProtection.DatabaseGuard, W>;
  /** How long `teardown prod` waits for PlanetScale to turn the protection back on: 60 seconds unless a test sets it. */
  readonly protectionDeadline?: Duration.Duration | undefined;
};

const defaultProtectionDeadline = Duration.seconds(60);

const profileFlag = Flag.String("profile").pipe(
  Flag.optional,
  Flag.withDescription("Alchemy profile whose Cloudflare and PlanetScale logins the teardown uses"),
);

const yesFlag = Flag.Boolean("yes").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Approve Alchemy's destroy plan without asking, as `alchemy destroy --yes` does"),
);

const refused = (message: string) => Function.pipe(message, CensusRun.userError(message));

const fromResult = <A>(result: Result.Result<A, string>) =>
  Result.match(result, { onFailure: refused, onSuccess: (value: A) => Effect.succeed(value) });

/** Opens the writing account for a confirmed deletion, or says why it could not open; nothing is deleted then. */
const openWriting = <W>(account: DeletionModule.WritingAccount<DestroyerModule.Destroyer, W>) =>
  Layer.build(account.layer).pipe(
    Effect.catchCause((cause) =>
      Function.pipe(
        cause,
        CensusRun.userError(`teardown could not start: ${Cause.pretty(cause)}\nNothing was deleted.`),
      ),
    ),
  );

/** A destroy that never began, as the command's refusal. */
const notBegun = (command: string) => ({
  DestroyRefused: (error: DestroyerModule.DestroyRefused) =>
    refused(
      Array.join(
        [`${command} refused: ${error.message} Nothing was deleted.`, ...Array.map(error.lines, (line) => `  ${line}`)],
        "\n",
      ),
    ),
  DestroyNotPlanned: (error: DestroyerModule.DestroyNotPlanned) =>
    refused(
      `${command}: the destroy of ${error.stack} on ${error.stage} could not be planned, so nothing was deleted: ${error.message}`,
    ),
});

/** One line per stack the command asked Alchemy to destroy, saying what happened. */
const outcomeLine = (stage: string, entry: StackResult) =>
  DestroyerModule.StackOutcome.$match(entry.outcome, {
    Destroyed: () => `destroyed  ${stage}  ${entry.stack}`,
    Empty: () => `nothing to destroy  ${stage}  ${entry.stack}`,
    Failed: (failed) => `destroy failed  ${stage}  ${entry.stack}: ${failed.message}`,
    Declined: (declined) =>
      declined.reason === "declined"
        ? `not destroyed  ${stage}  ${entry.stack}: Alchemy's plan was declined. Nothing of it was deleted.`
        : `not destroyed  ${stage}  ${entry.stack}: Alchemy's plan needs your approval, and this terminal cannot ask. Run it in a terminal, or pass --yes to approve it. Nothing of it was deleted.`,
    NotAsked: () => `not asked  ${stage}  ${entry.stack}: an earlier stack was declined. Nothing of it was deleted.`,
  });

const unfinished = (outcome: DestroyerModule.StackOutcome) =>
  !Function.pipe(outcome, DestroyerModule.StackOutcome.$is("Destroyed")) &&
  !Function.pipe(outcome, DestroyerModule.StackOutcome.$is("Empty"));

/**
 * Formats advice on what a rerun can and cannot finish of what a stage's census left over.
 *
 * A row, or an object a row names, the same command deletes. An object no row names it cannot: a destroy that converges
 * drops every row of its stage (`alchemy/src/Apply.ts:393-399`), a row a deploy beside the teardown wrote meanwhile
 * included, so its object is left with none, and the census cannot attribute an unattributed one to a row at all.
 */
const leftoverAdvice = (leftovers: ReadonlyArray<Census.Leftover>) => {
  const rows = Array.filter(leftovers, Census.Leftover.$is("Row"));

  const named = Array.filter(leftovers, (leftover) =>
    Census.Leftover.$match(leftover, {
      Cloud: (cloud) => Array.some(rows, (row) => row.stack === cloud.stack && row.fqn === cloud.id),
      Row: () => true,
      Unattributed: () => false,
    }),
  ).length;

  const unnamed = leftovers.length - named;

  const maybeRerun = Option.map(
    Option.liftPredicate(named, (count) => count > 0),
    (count) => `  ${count} of them a state row holds or names: run the same command again once the cause is cleared.`,
  );

  const maybeByHand = Option.map(
    Option.liftPredicate(unnamed, (count) => count > 0),
    (count) =>
      `  ${count} of them no state row of ours names, so the same command cannot delete them: a destroy that finishes drops every row of its stage, one a deploy beside it wrote included. Remove each by hand; no teardown command deletes an object without a row yet.`,
  );

  return Array.getSomes([maybeRerun, maybeByHand]);
};

/**
 * Ends a deleting command by running the stage census and failing if anything remains.
 *
 * Succeeds only when every destroy ran, nothing is left and no database on a standing stage has its protection off. A
 * census of one stage reports every object and row of it as left over, none as standing (`Census.ts`, `byName` and
 * `byRow`), so one a deploy beside the teardown wrote fails the command too.
 */
const finish = Effect.fnUntraced(function* (input: {
  readonly command: string;
  readonly context: Context.Context<Census.Census>;
  readonly scope: CensusScopeWithoutStage;
  readonly stage: string;
  readonly failed: number;
}) {
  const report = yield* CensusRun.takeCensus({
    context: input.context,
    scope: { ...input.scope, stage: Option.some(input.stage) },
  });

  yield* CensusRun.printLines(CensusRun.reportLines({ report, stage: Option.some(input.stage) }));

  const maybeUnfinishedLine = Option.map(
    Option.liftPredicate(input.failed, (count) => count > 0),
    (count) => `${count} destroy did not finish`,
  );

  const problems = [...Array.fromOption(maybeUnfinishedLine), ...CensusRun.censusProblems(report)];

  const advice = Array.isReadonlyArrayNonEmpty(report.leftovers)
    ? leftoverAdvice(report.leftovers)
    : ["  Run the same command again once the cause is cleared."];

  return yield* Array.isReadonlyArrayNonEmpty(problems)
    ? refused(Array.join([`${input.command}: ${Array.join(problems, ", ")}.`, ...advice], "\n"))
    : Effect.void;
});

/**
 * Builds the `teardown stage --stage <s> --confirm <s>` subcommand.
 *
 * Destroys every catalogued stack's state on one stage through Alchemy's own destroy, then takes the census of that
 * stage and fails, naming what is left, unless it is empty. Refuses the production stage, a stage the catalogue does
 * not know, a `--confirm` that is not `--stage`, a stage with a stack of a type it has no provider for, and a destroy
 * that would delete an object that is not that stack's on that stage. No stack on one stage reads another stack on the
 * same stage (the only cross-stack read is the production database, `apps/infra/src/Database.ts`), so the stacks go in
 * catalogue order.
 */
export const stageCommand = <E, W>(options: DeletingOptions<E, W>) =>
  Command.make(
    "stage",
    {
      stage: Flag.String("stage").pipe(Flag.withDescription("The stage to destroy, never prod")),
      confirm: Flag.String("confirm").pipe(Flag.withDescription("The stage again, exactly as typed")),
      yes: yesFlag,
      profile: profileFlag,
    },
    Effect.fnUntraced(function* (input) {
      const stage = yield* CensusRun.knownOrRefused({
        command: "teardown stage",
        stage: input.stage,
        stacks: options.stacks,
      });

      const deletion = yield* fromResult(
        DeletionModule.Deletion.ofStage({
          stage,
          typed: input.stage,
          confirm: input.confirm,
          production: options.production.stage,
        }),
      );

      const mailZone = yield* CensusRun.checkedMailZone({ notOursSending: options.notOursSending });

      const read = yield* CensusRun.openReadOnly({
        account: options.account({ profile: input.profile }),
        profile: input.profile,
      });

      const rows = yield* CensusRun.storedRows({
        context: read,
        stacks: Array.map(options.stacks, (stack) => stack.name),
        stage: Option.some(stage),
      });

      const holding = Function.pipe(
        options.stacks,
        Array.filter((stack) => Array.some(rows, (row) => row.stack === stack.name)),
        Array.map((stack) => stack.name),
      );

      const writing = yield* openWriting(options.writer({ profile: input.profile, deletion }));
      const destroyer = Context.get(writing, DestroyerModule.Destroyer);

      const prepared = yield* destroyer
        .prepareStage({ deletion, stacks: holding })
        .pipe(Effect.catchTags(notBegun("teardown stage")));

      yield* CensusRun.printLines([
        Array.isReadonlyArrayEmpty(holding)
          ? `teardown stage ${stage}: no stack holds a state row on ${stage}`
          : `teardown stage ${stage} destroys these stacks, in this order: ${Array.join(holding, ", ")}`,
      ]);

      const outcomes = yield* destroyer.apply({ prepared, approved: input.yes });

      yield* CensusRun.printLines(Array.map(outcomes, (outcome) => outcomeLine(stage, outcome)));

      return yield* finish({
        command: `teardown stage ${stage}`,
        context: read,
        scope: {
          stacks: options.stacks,
          notOurs: options.notOurs,
          notOursSending: options.notOursSending,
          mailZone,
        },
        stage,
        failed: Array.filter(outcomes, (entry) => unfinished(entry.outcome)).length,
      });
    }, Effect.scoped),
  ).pipe(
    Command.withDescription(
      "Destroy every stack of one stage through Alchemy, then prove it empty with the census. Refuses prod. It cannot tell a deployed test suite running on the stage from a kept stack, so check none runs first.",
    ),
  );

/**
 * Formats the stdout line `teardown prod` prints after restoring PlanetScale deletion protection.
 *
 * `on` means PlanetScale took the setting on a database it still held. When Alchemy's destroy of the stack finished,
 * the database's delete had been accepted: the provider's delete returns once PlanetScale accepts it, without waiting
 * for the database to go (`deleteUnprotectedDatabase`, `@alchemy.run/planetscale/src/Util.ts:45-68`), so the line says
 * so, and the census after it says whether the database still stands. A database PlanetScale still lists then has no
 * state row, so the leftover advice says to remove it by hand; the line says to look again first, because its delete
 * may still be running (inferred), and that the protection this run turned on must come off before a delete by hand.
 */
const protectionLine = (input: {
  readonly database: Option.Option<DeletionModule.ProductionDatabase>;
  readonly state: "on" | "gone" | "none";
  readonly destroyed: boolean;
}) =>
  Option.match(input.database, {
    onNone: () => "PlanetScale deletion protection: this destroy held no database, so it lifted none",
    onSome: (database) => {
      if (input.state === "gone") {
        return `PlanetScale deletion protection of ${database.name}: the database is deleted`;
      }

      return input.destroyed
        ? `PlanetScale deletion protection of ${database.name}: on, though PlanetScale had already accepted the database's delete, which the flag does not take back; the census below says whether it still stands. If it does, its delete may still be running: run \`pnpm teardown census\` again later, and only if it still lists the database, turn its protection off in PlanetScale and remove it by hand`
        : `PlanetScale deletion protection of ${database.name}: on`;
    },
  });

/**
 * Formats the stderr warning `teardown prod` prints when deletion protection cannot be confirmed on.
 *
 * Includes the command that turns it on and is printed where the guard ends, so an interrupt the mask held, which
 * replaces the command's own failure when the mask ends, cannot drop it.
 */
const unconfirmedLine = (error: DestroyerModule.ProtectionUnconfirmed) =>
  `PlanetScale deletion protection of ${error.database}: not confirmed, it may be off: ${error.message}. It is off if this run lifted it, and a deploy does not turn it on. Turn it on with: ${CensusRun.protectCommandFor({ name: error.database, organization: error.organization })}`;

const repairMessage = (error: DestroyerModule.ProtectionUnconfirmed) =>
  `teardown prod could not turn PlanetScale's deletion protection of ${error.database} back on. Turn it on with: ${CensusRun.protectCommandFor({ name: error.database, organization: error.organization })}`;

/**
 * Builds the `teardown prod --confirm-delete <database name>` subcommand.
 *
 * Refuses while anything that holds up the production stage stands, by the census's own reading. Prints what goes for
 * good, read from the census and the state rows, then requires the production database's name, as its state row holds
 * it, typed exactly. Destroys the production stage with its protection lifted for that one plan. On every ending after
 * the confirmation the process can act on, refused, failed, declined, Ctrl-C, SIGTERM or a closed terminal's SIGHUP
 * (`interruptOnHangup.ts`), it turns PlanetScale's deletion protection of the database back on unless the database is
 * deleted, within `protectionDeadline`, and prints the result. When the destroy ran, it then takes the census of the
 * stage, which reads the flag back from PlanetScale's list. A second signal while the protection is turned back on is
 * held until it ends. A SIGKILL or a lost machine ends the process where it stands, and after a closed terminal nobody
 * reads what it prints, so the flag may then be off unseen: `pnpm teardown census` without `--stage` says whether it
 * is, and `pnpm teardown protect` turns it on.
 */
export const prodCommand = <E, W>(options: DeletingOptions<E, W>) =>
  Command.make(
    "prod",
    {
      confirmDelete: Flag.String("confirm-delete").pipe(
        Flag.withDescription("The production database's name, as `pnpm teardown prod` prints it"),
      ),
      yes: yesFlag,
      profile: profileFlag,
    },
    Effect.fnUntraced(function* (input) {
      yield* Option.match(
        TeardownChecks.productionProblem({ production: options.production, stacks: options.stacks }),
        {
          onNone: () => Effect.void,
          onSome: (problem) => refused(`teardown prod refused: ${problem}. Nothing was deleted.`),
        },
      );

      const mailZone = yield* CensusRun.checkedMailZone({ notOursSending: options.notOursSending });

      const read = yield* CensusRun.openReadOnly({
        account: options.account({ profile: input.profile }),
        profile: input.profile,
      });

      const report = yield* CensusRun.takeCensus({
        context: read,
        scope: {
          stacks: options.stacks,
          notOurs: options.notOurs,
          notOursSending: options.notOursSending,
          stage: Option.none(),
          mailZone,
        },
      });

      const rows = yield* CensusRun.storedRows({
        context: read,
        stacks: Array.map(options.stacks, (stack) => stack.name),
        stage: Option.none(),
      });

      const standing = TeardownChecks.blockers({
        report,
        rows,
        stacks: options.stacks,
        production: options.production,
      });

      if (Array.isReadonlyArrayNonEmpty(standing)) {
        return yield* refused(
          Array.join(
            [
              `teardown prod refused: these still stand, and each needs ${options.production.stage}'s database or cannot be told apart from what does. Tear them down first, with \`pnpm teardown stage\`. Nothing was deleted.`,
              ...Array.map(standing, (line) => `  ${line}`),
            ],
            "\n",
          ),
        );
      }

      const maybeDatabase = yield* fromResult(
        TeardownChecks.productionDatabase({ rows, production: options.production }),
      );

      yield* CensusRun.printLines([
        ...TeardownChecks.forGoodLines({ report, rows, production: options.production }),
        Option.match(maybeDatabase, {
          onSome: (database) => `To delete it, --confirm-delete must be the database's name: ${database.name}`,
          onNone: () =>
            `The database's state row is gone, so this destroy holds no database, and the stage's name is the whole confirmation: --confirm-delete ${options.production.stage}`,
        }),
      ]);

      const deletion = yield* fromResult(
        DeletionModule.Deletion.ofProduction({
          stage: options.production.stage,
          typed: input.confirmDelete,
          database: maybeDatabase,
        }),
      );

      const writing = yield* openWriting(options.writer({ profile: input.profile, deletion }));
      const destroyer = Context.get(writing, DestroyerModule.Destroyer);

      const destroy = Effect.gen(function* () {
        const prepared = yield* destroyer
          .prepareProduction({ deletion })
          .pipe(Effect.catchTags(notBegun("teardown prod")));

        const outcomes = yield* destroyer.apply({ prepared, approved: input.yes });

        yield* CensusRun.printLines(Array.map(outcomes, (outcome) => outcomeLine(options.production.stage, outcome)));

        return outcomes;
      });

      const census = (outcomes: ReadonlyArray<StackResult>) =>
        finish({
          command: "teardown prod",
          context: read,
          scope: {
            stacks: options.stacks,
            notOurs: options.notOurs,
            notOursSending: options.notOursSending,
            mailZone,
          },
          stage: options.production.stage,
          failed: Array.filter(outcomes, (entry) => unfinished(entry.outcome)).length,
        });

      const deadline = options.protectionDeadline ?? defaultProtectionDeadline;

      // The guard runs on every ending the process sees, an interruption included: the mask holds an interruption
      // until it has run, and the deadline bounds it. Its line is printed here too, because a held interruption
      // replaces this block's failure when the mask ends (`effect/src/internal/effect.ts:4707-4714`), and with it the
      // command's message. The census runs after it, so it reads the flag the guard left.
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const applied = yield* Effect.exit(restore(destroy));
          const guarded = yield* Effect.result(destroyer.protectDatabase({ deletion, deadline }));

          const destroyed = Exit.match(applied, {
            onSuccess: (outcomes) =>
              Array.some(
                outcomes,
                (entry) =>
                  entry.stack === options.production.stack &&
                  Function.pipe(entry.outcome, DestroyerModule.StackOutcome.$is("Destroyed")),
              ),
            onFailure: () => false,
          });

          yield* Result.match(guarded, {
            onSuccess: (state) => CensusRun.printLines([protectionLine({ database: maybeDatabase, state, destroyed })]),
            onFailure: (unconfirmed) => CensusRun.printErrorLines([unconfirmedLine(unconfirmed)]),
          });

          const ended = yield* Exit.match(applied, {
            onSuccess: (outcomes) => Effect.exit(restore(census(outcomes))),
            onFailure: () => Effect.succeed(applied.pipe(Exit.asVoid)),
          });

          return yield* Result.match(guarded, {
            onSuccess: () => ended,
            onFailure: (unconfirmed) =>
              refused(
                Exit.match(ended, {
                  onSuccess: () => repairMessage(unconfirmed),
                  onFailure: (cause) => Array.join([causeMessage(cause), repairMessage(unconfirmed)], "\n"),
                }),
              ),
          });
        }),
      );
    }, Effect.scoped),
  ).pipe(
    Command.withDescription(
      "Destroy the production stage for good, once nothing else needs it, then prove it empty with the census. On every ending the process can act on, Ctrl-C and a closed terminal included, it turns the database's PlanetScale protection back on unless the database is deleted. After a SIGKILL, a lost machine, or a closed terminal or dropped SSH session, run `pnpm teardown census` without --stage, which reports the flag, and `pnpm teardown protect` if it is off.",
    ),
  );

/** What a failed command would have said, so a second failure can add to it. */
const causeMessage = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);

  return Option.getOrElse(
    Option.fromNullishOr(Predicate.isObject(error) ? CliError.getUserMessage(error) : undefined),
    () => Cause.pretty(cause),
  );
};

/**
 * Builds the `teardown protect --database <name> --organization <org>` subcommand.
 *
 * Turns PlanetScale's deletion protection of one database on, the repair `teardown prod` and the census name when it is
 * off. Deletes nothing and lifts nothing, and fails when PlanetScale has no such database, so a mistyped name never
 * reads as a repair.
 */
export const protectCommand = <E, W>(options: DeletingOptions<E, W>) =>
  Command.make(
    "protect",
    {
      database: Flag.String("database").pipe(Flag.withDescription("The database's name")),
      organization: Flag.String("organization").pipe(Flag.withDescription("The PlanetScale organization it is in")),
      profile: profileFlag,
    },
    Effect.fnUntraced(function* (input) {
      const context = yield* Layer.build(options.guard({ profile: input.profile })).pipe(
        Effect.catchCause((cause) =>
          Function.pipe(cause, CensusRun.userError(`teardown protect could not start: ${Cause.pretty(cause)}`)),
        ),
      );

      const guard = Context.get(context, DatabaseProtection.DatabaseGuard);

      const state = yield* guard
        .protect({ organization: input.organization, database: input.database })
        .pipe(
          Effect.catchTag("ProtectionNotChanged", (error) =>
            refused(
              `teardown protect: PlanetScale did not turn the deletion protection of ${input.database} on: ${error.message}`,
            ),
          ),
        );

      if (state === "gone") {
        return yield* refused(
          `teardown protect: PlanetScale has no database ${input.database} in ${input.organization}, so nothing was turned on. Check the name and organization \`pnpm teardown census\` prints.`,
        );
      }

      return yield* CensusRun.printLines([`PlanetScale deletion protection of ${input.database}: on`]);
    }, Effect.scoped),
  ).pipe(
    Command.withDescription(
      "Turn PlanetScale's deletion protection of one database on. It deletes nothing and can turn nothing off. A database PlanetScale does not have is an error.",
    ),
  );
