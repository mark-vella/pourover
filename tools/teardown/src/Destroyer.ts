import * as Alchemy from "alchemy";
import * as Alchemist from "alchemy/Alchemist";
import * as Operations from "alchemy/Alchemist/Operations";
import type { Plan } from "alchemy/Plan";
import { tryFindProviderRegistrationByType } from "alchemy/Provider";
import { Cli, renderApply } from "alchemy/Report";
import type { StackServices } from "alchemy/Stack";
import { State, type StateService, isResourceState } from "alchemy/State";
import type { ResourceState } from "alchemy/State/ResourceState";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Formatter from "effect/Formatter";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as String from "effect/String";

import * as AccountListing from "./AccountListing.ts";
import * as DatabaseProtection from "./DatabaseProtection.ts";
import type * as Deletion from "./Deletion.ts";
import type * as OwnedName from "./OwnedName.ts";
import * as Ownership from "./Ownership.ts";

/** A destroy refused before anything was deleted: why, in one sentence, and one line per row or stack it names. */
export class DestroyRefused extends Schema.TaggedError<DestroyRefused, { readonly brand: unique symbol }>()(
  "DestroyRefused",
  { message: Schema.String, lines: Schema.Array(Schema.String) },
) {}

/** A destroy could not be planned, or the account could not be listed, so nothing was deleted. */
export class DestroyNotPlanned extends Schema.TaggedError<DestroyNotPlanned, { readonly brand: unique symbol }>()(
  "DestroyNotPlanned",
  { stack: Schema.String, stage: Schema.String, message: Schema.String },
) {}

/** PlanetScale did not confirm the production database's deletion protection is back on. */
export class ProtectionUnconfirmed extends Schema.TaggedError<
  ProtectionUnconfirmed,
  { readonly brand: unique symbol }
>()("ProtectionUnconfirmed", { database: Schema.String, organization: Schema.String, message: Schema.String }) {}

/** What happened to one stack of a destroy. */
export type StackOutcome = Data.TaggedEnum<{
  Destroyed: {};
  /** The stage held no row of it. */
  Empty: {};
  /** Alchemy's apply failed; what it deleted stays deleted. */
  Failed: { readonly message: string };
  /** The person did not approve Alchemy's plan, or no terminal could ask; nothing of it was deleted. */
  Declined: { readonly reason: "declined" | "no-terminal" };
  /** An earlier stack was declined, so this one was not asked about; nothing of it was deleted. */
  NotAsked: {};
}>;

/** Constructors and matchers for {@link StackOutcome}. */
export const StackOutcome = Data.taggedEnum<StackOutcome>();

const preparing: unique symbol = Symbol("@pourover/teardown/Destroyer/preparing");

/**
 * A destroy whose ownership and provider checks passed, planned and not yet applied.
 *
 * Only {@link Destroyer}'s `prepareStage` and `prepareProduction` make one: the constructor takes a symbol this module
 * does not export, and the private field makes the type nominal, as `Deletion`'s does, so an object of the same fields
 * is not one (`test/Deletion.test.ts` holds that under `@ts-expect-error`). `database` is the production database the
 * apply lifts PlanetScale's protection of, which only `prepareProduction` sets.
 */
// @public -- what `prepareStage` and `prepareProduction` return, and the caller holds until `apply`.
export class PreparedDestroy {
  declare private readonly checked: true;
  readonly stage: string;
  readonly stacks: ReadonlyArray<{ readonly stack: string; readonly plan: Alchemist.StackPlan<undefined> }>;
  readonly database: Option.Option<Deletion.ProductionDatabase>;

  constructor(token: typeof preparing, fields: Pick<PreparedDestroy, "stage" | "stacks" | "database">) {
    void token;
    this.stage = fields.stage;
    this.stacks = fields.stacks;
    this.database = fields.database;
  }
}

/** Service interface for planning, applying, and protecting teardown destroys. */
export type DestroyerService = {
  /**
   * Plans Alchemy's destroy of each stack on the confirmed stage and checks ownership.
   *
   * Refused before any plan when a row of one is of a type no provider here deletes; refused before any delete when a
   * plan would delete an object that is not that stack's on that stage. A stage deletion never lifts a protection: a
   * row stored with `RemovalPolicy.protect()` refuses its plan (`alchemy/src/Plan.ts:2674-2716`).
   */
  readonly prepareStage: (input: {
    readonly deletion: Deletion.Deletion<Deletion.StageScope>;
    readonly stacks: ReadonlyArray<string>;
  }) => Effect.Effect<PreparedDestroy, DestroyRefused | DestroyNotPlanned, Scope.Scope>;
  /**
   * Plans the destroy of the production stack with protected rows temporarily read as unprotected.
   *
   * Checks ownership as `prepareStage` does, and refuses when the plan's database is not the one `deletion` confirmed.
   */
  readonly prepareProduction: (input: {
    readonly deletion: Deletion.Deletion<Deletion.ProductionScope>;
  }) => Effect.Effect<PreparedDestroy, DestroyRefused | DestroyNotPlanned, Scope.Scope>;
  /**
   * Applies each stack's plan in order after approval and stops at the first declined stack.
   *
   * For a production destroy it turns PlanetScale's protection off after approval and before the first delete. An
   * interruption ends it.
   */
  readonly apply: (input: {
    readonly prepared: PreparedDestroy;
    readonly approved: boolean;
  }) => Effect.Effect<ReadonlyArray<{ readonly stack: string; readonly outcome: StackOutcome }>>;
  /**
   * Turns PlanetScale's protection of the confirmed database back on within `deadline`.
   *
   * Returns `"on"`, `"gone"` once it is deleted, or `"none"` when the deletion names no database. PlanetScale that has
   * not answered by `deadline` is `ProtectionUnconfirmed`: the call is interrupted, even when this runs where
   * interruption is masked, because the deadline races it in a fiber of its own
   * (`repos/effect/packages/effect/src/internal/effect.ts:1863`, `:4020-4039`).
   */
  readonly protectDatabase: (input: {
    readonly deletion: Deletion.Deletion<Deletion.ProductionScope>;
    readonly deadline: Duration.Duration;
  }) => Effect.Effect<"on" | "gone" | "none", ProtectionUnconfirmed>;
};

/**
 * Wraps the state store so protected rows of `stack`/`stage` read as `destroy` for one plan.
 *
 * Only `get` changes, which is what the plan reads every row with; the store itself is never rewritten here. A row
 * Alchemy then deletes keeps its policy while it is deleted, and every row the plan does not reach keeps `protect` in
 * the store, so a plain destroy stays refused while one remains.
 */
const releasing = (
  state: Layer.Layer<State, never, StackServices>,
  target: { readonly stack: string; readonly stage: string },
) =>
  Layer.effect(
    State,
    Effect.gen(function* () {
      const resolve = yield* State;

      // @effect-diagnostics-next-line returnEffectInGen:off -- the State service is itself the Effect that opens the store (`alchemy/src/State/State.ts:34`).
      return Effect.map(resolve, (service): StateService => ({
        ...service,
        get: (key) =>
          Effect.map(service.get(key), (row) =>
            key.stack === target.stack &&
            key.stage === target.stage &&
            isResourceState(row) &&
            row.removalPolicy === "protect"
              ? { ...row, removalPolicy: "destroy" as const }
              : row,
          ),
      }));
    }),
  ).pipe(Layer.provide(state));

// Alchemy's destroy error lists each failed delete with its error, stack trace included; the lines of a trace go.
const withoutTraces = (text: string) =>
  Function.pipe(
    String.split(text, "\n"),
    Array.filter((line) => !/^\s+at /u.test(line)),
    Array.join("\n"),
  );

const messageOf = Function.flow(Cause.squash, Formatter.format, withoutTraces);

/** A failure as a value, for the caller to report; an interruption stays an interruption. */
const unlessInterrupted =
  <A>(onFailure: (message: string) => A) =>
  (cause: Cause.Cause<unknown>) =>
    Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(onFailure(messageOf(cause)));

/** Each generation a delete node removes: the row, and the old generations of a replacement it never finished. */
const generations = (state: ResourceState): ReadonlyArray<Ownership.DeleteTarget> => {
  const old = state.status === "replacing" || state.status === "replaced" ? generations(state.old) : [];

  return [{ fqn: state.fqn, type: state.resourceType, attributes: state.attr }, ...old];
};

const targetsOf = (plan: Plan) =>
  Function.pipe(
    Record.values(plan.deletions),
    Array.flatMap((node) => (node === undefined ? [] : generations(node.state))),
  );

/** Service that plans, verifies ownership for, and applies teardown destroys through Alchemy. */
export class Destroyer extends Context.Service<Destroyer, DestroyerService>()("@pourover/teardown/Destroyer") {
  /**
   * Constructs a {@link DestroyerService} over the given providers, state store, and ownership catalogue.
   *
   * `providers` must hold a provider for every type the stacks' rows name, and `state` is the store every stack deploys
   * through. Each stack is rebuilt by name with no program, as `alchemy destroy` builds it without running its program
   * (`Alchemist/Operations.ts:246-280`), so no test file or deploy entry is imported to reach a stack. `stacks` and
   * `notOursSending` are the catalogue every planned delete is read back through, and `production` names the only stack
   * and stage whose protection a destroy lifts. Reads the account through `AccountListing` and lifts and restores
   * PlanetScale's protection through `DatabaseProtection`.
   */
  static readonly make = Effect.fnUntraced(function* <ROut>(options: {
    readonly providers: Layer.Layer<ROut, never, StackServices>;
    readonly state: Layer.Layer<State, never, StackServices>;
    readonly profile: Option.Option<string>;
    readonly stacks: ReadonlyArray<OwnedName.OwnedStack>;
    readonly notOursSending: ReadonlyArray<OwnedName.NotOursSending>;
    readonly production: { readonly stack: string; readonly stage: string; readonly database: string };
  }) {
    const services = yield* Effect.context<Alchemist.Services | Cli>();
    const cli = yield* Cli;
    const listing = yield* AccountListing.AccountListing;
    const protection = yield* DatabaseProtection.DatabaseProtection;

    const profileOption = Option.match(options.profile, {
      onNone: () => ({}),
      onSome: (name) => ({ profile: name }),
    });

    const targetOf = (input: { readonly stack: string; readonly stage: string; readonly release: boolean }) =>
      Alchemy.Stack(
        input.stack,
        {
          providers: options.providers,
          state: input.release ? releasing(options.state, { stack: input.stack, stage: input.stage }) : options.state,
        },
        Effect.succeed({}),
      );

    /** The types of `stack`'s rows on `stage` that no provider here deletes, read before any plan. */
    const unprovided = Effect.fnUntraced(function* (input: { readonly stack: string; readonly stage: string }) {
      const context = yield* Operations.buildProviders(
        targetOf({ stack: input.stack, stage: input.stage, release: false }),
        profileOption,
      );

      return yield* Effect.gen(function* () {
        const open = yield* State;
        const store = yield* open;
        const fqns = yield* store.list({ stack: input.stack, stage: input.stage });

        const rows = yield* Effect.forEach(fqns, (fqn) => store.get({ stack: input.stack, stage: input.stage, fqn }), {
          concurrency: 1,
        });

        const types = Array.dedupe(Array.flatMap(rows, (row) => (isResourceState(row) ? [row.resourceType] : [])));

        return yield* Effect.filter(types, (type) =>
          Effect.map(tryFindProviderRegistrationByType(type), Option.isNone),
        );
      }).pipe(Effect.provideContext(context));
    });

    const prepare = Effect.fnUntraced(function* (input: {
      readonly stage: string;
      readonly stacks: ReadonlyArray<string>;
      readonly release: boolean;
    }) {
      const notPlanned = (stack: string, cause: Cause.Cause<unknown>) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : DestroyNotPlanned.make({ stack, stage: input.stage, message: messageOf(cause) });

      const missing = yield* Effect.forEach(
        input.stacks,
        (stack) =>
          unprovided({ stack, stage: input.stage }).pipe(
            Effect.map((types) => ({ stack, types })),
            Effect.catchCause((cause) => notPlanned(stack, cause)),
          ),
        { concurrency: 1 },
      );

      const unreachable = Array.filter(missing, (entry) => Array.isReadonlyArrayNonEmpty(entry.types));

      if (Array.isReadonlyArrayNonEmpty(unreachable)) {
        return yield* DestroyRefused.make({
          message: `this command does not tear down ${Array.join(
            Array.map(unreachable, (entry) => entry.stack),
            ", ",
          )} on ${input.stage}: it has no provider for every type its rows hold.`,
          lines: Array.map(
            unreachable,
            (entry) => `${entry.stack} on ${input.stage} holds ${Array.join(entry.types, ", ")}`,
          ),
        });
      }

      const plans = yield* Effect.forEach(
        input.stacks,
        (stack) =>
          Alchemist.plan({
            stack: targetOf({ stack, stage: input.stage, release: input.release }),
            stage: input.stage,
            operation: "destroy",
            ...profileOption,
          }).pipe(
            Effect.map((plan) => ({ stack, plan })),
            Effect.catchCause((cause) => notPlanned(stack, cause)),
          ),
        { concurrency: 1 },
      );

      const listed = yield* listing.list.pipe(
        Effect.catchCause((cause) =>
          notPlanned(
            Array.join(input.stacks, ", "),
            Cause.map(cause, (incomplete) =>
              Array.join(
                [
                  "the account could not be listed, so the owner of what the destroy deletes cannot be read",
                  ...Array.map(incomplete.failures, (failure) => `  ${failure.source}: ${failure.message}`),
                ],
                "\n",
              ),
            ),
          ),
        ),
      );

      const foreign = Function.pipe(
        plans,
        Array.map((entry) => ({
          stack: entry.stack,
          lines: Ownership.foreignTargets({
            stack: entry.stack,
            stage: input.stage,
            targets: targetsOf(entry.plan.native),
            listing: listed.objects,
            logins: listed.logins,
            stacks: options.stacks,
            notOursSending: options.notOursSending,
          }),
        })),
        Array.filter((entry) => Array.isReadonlyArrayNonEmpty(entry.lines)),
      );

      if (Array.isReadonlyArrayNonEmpty(foreign)) {
        return yield* DestroyRefused.make({
          message: `a destroy of ${Array.join(
            Array.map(foreign, (entry) => entry.stack),
            ", ",
          )} on ${input.stage} would delete objects that are not this repository's on ${input.stage}.`,
          lines: Array.flatMap(foreign, (entry) => entry.lines),
        });
      }

      return plans;
    });

    const prepareStage: DestroyerService["prepareStage"] = Effect.fnUntraced(function* (input) {
      const stage = input.deletion.scope.stage;

      // `Deletion.ofStage` refuses the production stage; a stage deletion never reaches it here either.
      if (stage === options.production.stage) {
        return yield* DestroyRefused.make({ message: `a stage deletion never destroys ${stage}.`, lines: [] });
      }

      const plans = yield* prepare({ stage, stacks: input.stacks, release: false });

      return new PreparedDestroy(preparing, { stage, stacks: plans, database: Option.none() });
    }, Effect.provideContext(services));

    const prepareProduction: DestroyerService["prepareProduction"] = Effect.fnUntraced(function* (input) {
      const stage = input.deletion.scope.stage;
      const maybeConfirmed = input.deletion.scope.database;
      const refuse = (message: string) => DestroyRefused.make({ message, lines: [] });

      if (stage !== options.production.stage) {
        return yield* refuse(`the production deletion is of ${options.production.stage}, not ${stage}.`);
      }

      const plans = yield* prepare({ stage, stacks: [options.production.stack], release: true });

      const maybePlanned = Function.pipe(
        plans,
        Array.flatMap((entry) => Option.toArray(Record.get(entry.plan.native.deletions, options.production.database))),
        Array.findFirst((node) => node !== undefined),
      );

      const maybeDatabase = Option.flatMap(maybePlanned, (node) =>
        node === undefined
          ? Option.none()
          : Function.pipe(
              node.state.attr,
              Schema.decodeUnknownOption(
                Schema.Struct({ name: Schema.NonEmptyString, organization: Schema.NonEmptyString }),
              ),
            ),
      );

      const matches = Option.match(maybeConfirmed, {
        onNone: () => Option.isNone(maybePlanned),
        onSome: (wanted) =>
          Option.exists(
            maybeDatabase,
            (database) => database.name === wanted.name && database.organization === wanted.organization,
          ),
      });

      if (!matches) {
        const named = (value: Option.Option<{ readonly name: string }>) =>
          Option.match(value, { onNone: () => "no database", onSome: (database) => database.name });

        return yield* refuse(
          `the destroy of ${options.production.stack} on ${stage} would delete ${named(maybeDatabase)}, not the database confirmed, ${named(maybeConfirmed)}.`,
        );
      }

      return new PreparedDestroy(preparing, { stage, stacks: plans, database: maybeDatabase });
    }, Effect.provideContext(services));

    const apply: DestroyerService["apply"] = Effect.fnUntraced(function* (input) {
      const stage = input.prepared.stage;

      const lifted = (stack: string) =>
        Option.match(input.prepared.database, {
          onNone: () => Effect.succeedNone,
          onSome: (database) =>
            protection.lift({ organization: database.organization, database: database.name }).pipe(
              Effect.as(Option.none<StackOutcome>()),
              Effect.catchCause(
                unlessInterrupted((message) =>
                  Option.some(
                    StackOutcome.Failed({
                      message: `PlanetScale did not lift the deletion protection of ${database.name}, so nothing of ${stack} was deleted: ${message}`,
                    }),
                  ),
                ),
              ),
            ),
        });

      const one = Effect.fnUntraced(function* (entry: {
        readonly stack: string;
        readonly plan: Alchemist.StackPlan<undefined>;
      }) {
        if (!Alchemist.hasChanges(entry.plan)) {
          return StackOutcome.Empty();
        }

        if (!input.approved) {
          const maybeAnswer = yield* cli.approvePlan(entry.plan.native, { stage }).pipe(
            Effect.map((yes) => (yes ? Option.none() : Option.some(StackOutcome.Declined({ reason: "declined" })))),
            Effect.catchTag("NonInteractiveTerminal", () =>
              Effect.succeedSome(StackOutcome.Declined({ reason: "no-terminal" })),
            ),
          );

          if (Option.isSome(maybeAnswer)) {
            return maybeAnswer.value;
          }
        }

        const maybeRefused = yield* lifted(entry.stack);

        if (Option.isSome(maybeRefused)) {
          return maybeRefused.value;
        }

        return yield* Alchemist.apply(entry.plan).pipe(
          renderApply(entry.plan.native, { stage }),
          Effect.as(StackOutcome.Destroyed()),
          Effect.catchCause(unlessInterrupted((message) => StackOutcome.Failed({ message }))),
        );
      });

      // Once a stack is declined, the rest are not asked about.
      const declined = yield* Ref.make(false);

      return yield* Effect.forEach(
        input.prepared.stacks,
        (next) =>
          Effect.gen(function* () {
            const stop = yield* Ref.get(declined);
            const asked = stop ? Effect.succeed(StackOutcome.NotAsked()) : one(next);
            const outcome = yield* asked;

            yield* Ref.set(declined, stop || Function.pipe(outcome, StackOutcome.$is("Declined")));

            return { stack: next.stack, outcome };
          }),
        { concurrency: 1 },
      );
    }, Effect.provideContext(services));

    const protectDatabase: DestroyerService["protectDatabase"] = (input) =>
      Option.match(input.deletion.scope.database, {
        onNone: () => Effect.succeed("none" as const),
        onSome: (database) =>
          protection.protect({ organization: database.organization, database: database.name }).pipe(
            Effect.mapError((error) =>
              ProtectionUnconfirmed.make({
                database: database.name,
                organization: database.organization,
                message: error.message,
              }),
            ),
            Effect.timeoutOrElse({
              duration: input.deadline,
              orElse: () =>
                ProtectionUnconfirmed.make({
                  database: database.name,
                  organization: database.organization,
                  message: `PlanetScale did not answer within ${Duration.format(input.deadline)}`,
                }),
            }),
          ),
      });

    return { prepareStage, prepareProduction, apply, protectDatabase } satisfies DestroyerService;
  });

  /** Layer constructing a {@link Destroyer} with the given providers, state store, and catalogue. */
  static readonly layerWith = <ROut>(options: Parameters<typeof Destroyer.make<ROut>>[0]) =>
    Layer.effect(this, this.make(options));
}
