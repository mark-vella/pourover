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

import { AccountListing } from "./AccountListing.ts";
import { DatabaseProtection } from "./DatabaseProtection.ts";
import type { Deletion, ProductionDatabase, ProductionScope, StageScope } from "./Deletion.ts";
import type { NotOursSending, OwnedStack } from "./OwnedName.ts";
import { type DeleteTarget, foreignTargets } from "./Ownership.ts";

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

export const StackOutcome = Data.taggedEnum<StackOutcome>();

const preparing: unique symbol = Symbol("@pourover/teardown/Destroyer/preparing");

/**
 * A destroy whose checks passed, planned and not yet applied. Only {@link Destroyer}'s `prepareStage` and
 * `prepareProduction` make one: the constructor takes a symbol this module does not export, and the private field
 * makes the type nominal, as `Deletion`'s does, so an object of the same fields is not one (`test/Deletion.test.ts`
 * holds that under `@ts-expect-error`). `database` is the production database the apply lifts PlanetScale's protection
 * of, which only `prepareProduction` sets.
 */
// @public -- what `prepareStage` and `prepareProduction` return, and the caller holds until `apply`.
export class PreparedDestroy {
  declare private readonly checked: true;
  readonly stage: string;
  readonly stacks: ReadonlyArray<{ readonly stack: string; readonly plan: Alchemist.StackPlan<undefined> }>;
  readonly database: Option.Option<ProductionDatabase>;

  constructor(token: typeof preparing, fields: Pick<PreparedDestroy, "stage" | "stacks" | "database">) {
    void token;
    this.stage = fields.stage;
    this.stacks = fields.stacks;
    this.database = fields.database;
  }
}

export type DestroyerService = {
  /**
   * Plans Alchemy's destroy of each of `stacks` on the stage `deletion` confirmed, in that order, and checks it. Refused
   * before any plan when a row of one is of a type no provider here deletes; refused before any delete when a plan
   * would delete an object that is not that stack's on that stage. A stage deletion never lifts a protection: a row
   * stored with `RemovalPolicy.protect()` refuses its plan (`alchemy/src/Plan.ts:2674-2716`).
   */
  readonly prepareStage: (input: {
    readonly deletion: Deletion<StageScope>;
    readonly stacks: ReadonlyArray<string>;
  }) => Effect.Effect<PreparedDestroy, DestroyRefused | DestroyNotPlanned, Scope.Scope>;
  /**
   * Plans the destroy of the production stack and stage with its protected rows read as unprotected for this one plan,
   * and checks it as `prepareStage` does. Refused when the plan's database is not the one `deletion` confirmed.
   */
  readonly prepareProduction: (input: {
    readonly deletion: Deletion<ProductionScope>;
  }) => Effect.Effect<PreparedDestroy, DestroyRefused | DestroyNotPlanned, Scope.Scope>;
  /**
   * Applies each stack's plan in order, after the person's approval unless `approved`, and stops asking at the first
   * stack declined. For a production destroy it turns PlanetScale's protection off after approval and before the first
   * delete. An interruption ends it.
   */
  readonly apply: (input: {
    readonly prepared: PreparedDestroy;
    readonly approved: boolean;
  }) => Effect.Effect<ReadonlyArray<{ readonly stack: string; readonly outcome: StackOutcome }>>;
  /**
   * Turns PlanetScale's protection of the database `deletion` confirmed back on: `"on"`, `"gone"` once it is deleted,
   * or `"none"` when the deletion names no database. PlanetScale that has not answered by `deadline` is
   * `ProtectionUnconfirmed`: the call is interrupted, even when this runs where interruption is masked, because the
   * deadline races it in a fiber of its own (`repos/effect/packages/effect/src/internal/effect.ts:1789`, `:3936-3955`).
   */
  readonly protectDatabase: (input: {
    readonly deletion: Deletion<ProductionScope>;
    readonly deadline: Duration.Duration;
  }) => Effect.Effect<"on" | "gone" | "none", ProtectionUnconfirmed>;
};

/**
 * The state store as one destroy plan reads it: a row of `stack`/`stage` stored with the protect policy reads as
 * destroy. Only `get` changes, which is what the plan reads every row with; the store itself is never rewritten here.
 * A row Alchemy then deletes keeps its policy while it is deleted, and every row the plan does not reach keeps
 * `protect` in the store, so a plain destroy stays refused while one remains.
 */
const releasing = (
  state: Layer.Layer<State, never, StackServices>,
  { stack, stage }: { stack: string; stage: string },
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
            key.stack === stack && key.stage === stage && isResourceState(row) && row.removalPolicy === "protect"
              ? { ...row, removalPolicy: "destroy" as const }
              : row,
          ),
      }));
    }),
  ).pipe(Layer.provide(state));

// Alchemy's destroy error lists each failed delete with its error, stack trace included; the lines of a trace go.
const withoutTraces = (text: string) =>
  Function.pipe(
    String.split("\n")(text),
    Array.filter((line) => !/^\s+at /u.test(line)),
    Array.join("\n"),
  );

const messageOf = (cause: Cause.Cause<unknown>) => cause.pipe(Cause.squash, Formatter.format, withoutTraces);

/** A failure as a value, for the caller to report; an interruption stays an interruption. */
const unlessInterrupted =
  <A>(onFailure: (message: string) => A) =>
  (cause: Cause.Cause<unknown>) =>
    Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(onFailure(messageOf(cause)));

/** Each generation a delete node removes: the row, and the old generations of a replacement it never finished. */
const generations = (state: ResourceState): ReadonlyArray<DeleteTarget> => {
  const old = state.status === "replacing" || state.status === "replaced" ? generations(state.old) : [];

  return [{ fqn: state.fqn, type: state.resourceType, attributes: state.attr }, ...old];
};

const targetsOf = (plan: Plan) =>
  Function.pipe(
    Record.values(plan.deletions),
    Array.flatMap((node) => (node === undefined ? [] : generations(node.state))),
  );

const DatabaseRow = Schema.Struct({ name: Schema.NonEmptyString, organization: Schema.NonEmptyString });

export class Destroyer extends Context.Service<Destroyer, DestroyerService>()("@pourover/teardown/Destroyer") {
  /**
   * The destroy over `providers`, which must hold a provider for every type the stacks' rows name, and `state`, the
   * store every stack deploys through. Each stack is rebuilt by name with no program, as `alchemy destroy` builds it
   * without running its program (`Alchemist/Operations.ts:246-280`), so no test file or deploy entry is imported to
   * reach a stack. `stacks` and `notOursSending` are the catalogue every planned delete is read back through, and
   * `production` names the only stack and stage whose protection a destroy lifts. It reads the account through the
   * `AccountListing` and lifts and restores PlanetScale's protection through the `DatabaseProtection` it is built with.
   */
  static readonly make = Effect.fnUntraced(function* <ROut>({
    providers,
    state,
    profile,
    stacks,
    notOursSending,
    production,
  }: {
    readonly providers: Layer.Layer<ROut, never, StackServices>;
    readonly state: Layer.Layer<State, never, StackServices>;
    readonly profile: Option.Option<string>;
    readonly stacks: ReadonlyArray<OwnedStack>;
    readonly notOursSending: ReadonlyArray<NotOursSending>;
    readonly production: { readonly stack: string; readonly stage: string; readonly database: string };
  }) {
    const services = yield* Effect.context<Alchemist.Services | Cli>();
    const cli = yield* Cli;
    const listing = yield* AccountListing;
    const protection = yield* DatabaseProtection;
    const profileOption = Option.match(profile, { onNone: () => ({}), onSome: (name) => ({ profile: name }) });

    const targetOf = ({ stack, stage, release }: { stack: string; stage: string; release: boolean }) =>
      Alchemy.Stack(
        stack,
        { providers, state: release ? releasing(state, { stack, stage }) : state },
        Effect.succeed({}),
      );

    /** The types of `stack`'s rows on `stage` that no provider here deletes, read before any plan. */
    const unprovided = Effect.fnUntraced(function* ({ stack, stage }: { stack: string; stage: string }) {
      const context = yield* Operations.buildProviders(targetOf({ stack, stage, release: false }), profileOption);

      return yield* Effect.gen(function* () {
        const open = yield* State;
        const store = yield* open;
        const fqns = yield* store.list({ stack, stage });
        const rows = yield* Effect.forEach(fqns, (fqn) => store.get({ stack, stage, fqn }), { concurrency: 1 });
        const types = Array.dedupe(Array.flatMap(rows, (row) => (isResourceState(row) ? [row.resourceType] : [])));

        return yield* Effect.filter(types, (type) =>
          Effect.map(tryFindProviderRegistrationByType(type), Option.isNone),
        );
      }).pipe(Effect.provideContext(context));
    });

    const prepare = Effect.fnUntraced(function* ({
      stage,
      stacks: names,
      release,
    }: {
      readonly stage: string;
      readonly stacks: ReadonlyArray<string>;
      readonly release: boolean;
    }) {
      const notPlanned = (stack: string) => (cause: Cause.Cause<unknown>) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.fail(DestroyNotPlanned.make({ stack, stage, message: messageOf(cause) }));

      const missing = yield* Effect.forEach(
        names,
        (stack) =>
          unprovided({ stack, stage }).pipe(
            Effect.map((types) => ({ stack, types })),
            Effect.catchCause(notPlanned(stack)),
          ),
        { concurrency: 1 },
      );

      const unreachable = Array.filter(missing, ({ types }) => Array.isReadonlyArrayNonEmpty(types));

      if (Array.isReadonlyArrayNonEmpty(unreachable)) {
        return yield* DestroyRefused.make({
          message: `this command does not tear down ${Array.join(
            Array.map(unreachable, ({ stack }) => stack),
            ", ",
          )} on ${stage}: it has no provider for every type its rows hold.`,
          lines: Array.map(unreachable, ({ stack, types }) => `${stack} on ${stage} holds ${Array.join(types, ", ")}`),
        });
      }

      const plans = yield* Effect.forEach(
        names,
        (stack) =>
          Alchemist.plan({
            stack: targetOf({ stack, stage, release }),
            stage,
            operation: "destroy",
            ...profileOption,
          }).pipe(
            Effect.map((plan) => ({ stack, plan })),
            Effect.catchCause(notPlanned(stack)),
          ),
        { concurrency: 1 },
      );

      const listed = yield* listing.list.pipe(
        Effect.catchCause((cause) =>
          notPlanned(Array.join(names, ", "))(
            Cause.map(cause, (incomplete) =>
              Array.join(
                [
                  "the account could not be listed, so the owner of what the destroy deletes cannot be read",
                  ...Array.map(incomplete.failures, ({ source, message }) => `  ${source}: ${message}`),
                ],
                "\n",
              ),
            ),
          ),
        ),
      );

      const foreign = Function.pipe(
        plans,
        Array.map(({ stack, plan }) => ({
          stack,
          lines: foreignTargets({
            stack,
            stage,
            targets: targetsOf(plan.native),
            listing: listed.objects,
            logins: listed.logins,
            stacks,
            notOursSending,
          }),
        })),
        Array.filter(({ lines }) => Array.isReadonlyArrayNonEmpty(lines)),
      );

      if (Array.isReadonlyArrayNonEmpty(foreign)) {
        return yield* DestroyRefused.make({
          message: `a destroy of ${Array.join(
            Array.map(foreign, ({ stack }) => stack),
            ", ",
          )} on ${stage} would delete objects that are not this repository's on ${stage}.`,
          lines: Array.flatMap(foreign, ({ lines }) => lines),
        });
      }

      return plans;
    });

    const prepareStage: DestroyerService["prepareStage"] = Effect.fnUntraced(function* ({ deletion, stacks: names }) {
      const { stage } = deletion.scope;

      // `Deletion.ofStage` refuses the production stage; a stage deletion never reaches it here either.
      if (stage === production.stage) {
        return yield* DestroyRefused.make({ message: `a stage deletion never destroys ${stage}.`, lines: [] });
      }

      const plans = yield* prepare({ stage, stacks: names, release: false });

      return new PreparedDestroy(preparing, { stage, stacks: plans, database: Option.none() });
    }, Effect.provideContext(services));

    const prepareProduction: DestroyerService["prepareProduction"] = Effect.fnUntraced(function* ({ deletion }) {
      const { stage, database: confirmed } = deletion.scope;
      const refuse = (message: string) => DestroyRefused.make({ message, lines: [] });

      if (stage !== production.stage) {
        return yield* refuse(`the production deletion is of ${production.stage}, not ${stage}.`);
      }

      const plans = yield* prepare({ stage, stacks: [production.stack], release: true });

      const planned = Function.pipe(
        plans,
        Array.flatMap(({ plan }) => Option.toArray(Record.get(plan.native.deletions, production.database))),
        Array.findFirst((node) => node !== undefined),
      );

      const database = Option.flatMap(planned, (node) =>
        node === undefined ? Option.none() : Schema.decodeUnknownOption(DatabaseRow)(node.state.attr),
      );

      const matches = Option.match(confirmed, {
        onNone: () => Option.isNone(planned),
        onSome: (wanted) =>
          Option.exists(
            database,
            ({ name, organization }) => name === wanted.name && organization === wanted.organization,
          ),
      });

      if (!matches) {
        const named = (value: Option.Option<{ readonly name: string }>) =>
          Option.match(value, { onNone: () => "no database", onSome: ({ name }) => name });

        return yield* refuse(
          `the destroy of ${production.stack} on ${stage} would delete ${named(database)}, not the database confirmed, ${named(confirmed)}.`,
        );
      }

      return new PreparedDestroy(preparing, { stage, stacks: plans, database });
    }, Effect.provideContext(services));

    const apply: DestroyerService["apply"] = Effect.fnUntraced(function* ({ prepared, approved }) {
      const { stage } = prepared;

      const lifted = (stack: string) =>
        Option.match(prepared.database, {
          onNone: () => Effect.succeedNone,
          onSome: ({ name, organization }) =>
            protection.lift({ organization, database: name }).pipe(
              Effect.as(Option.none<StackOutcome>()),
              Effect.catchCause(
                unlessInterrupted((message) =>
                  Option.some(
                    StackOutcome.Failed({
                      message: `PlanetScale did not lift the deletion protection of ${name}, so nothing of ${stack} was deleted: ${message}`,
                    }),
                  ),
                ),
              ),
            ),
        });

      const one = Effect.fnUntraced(function* ({
        stack,
        plan,
      }: {
        readonly stack: string;
        readonly plan: Alchemist.StackPlan<undefined>;
      }) {
        if (!Alchemist.hasChanges(plan)) {
          return StackOutcome.Empty();
        }

        if (!approved) {
          const answer = yield* cli.approvePlan(plan.native, { stage }).pipe(
            Effect.map((yes) => (yes ? Option.none() : Option.some(StackOutcome.Declined({ reason: "declined" })))),
            Effect.catchTag("NonInteractiveTerminal", () =>
              Effect.succeedSome(StackOutcome.Declined({ reason: "no-terminal" })),
            ),
          );

          if (Option.isSome(answer)) {
            return answer.value;
          }
        }

        const refused = yield* lifted(stack);

        if (Option.isSome(refused)) {
          return refused.value;
        }

        return yield* Alchemist.apply(plan).pipe(
          renderApply(plan.native, { stage }),
          Effect.as(StackOutcome.Destroyed()),
          Effect.catchCause(unlessInterrupted((message) => StackOutcome.Failed({ message }))),
        );
      });

      // Once a stack is declined, the rest are not asked about.
      const declined = yield* Ref.make(false);

      return yield* Effect.forEach(
        prepared.stacks,
        (next) =>
          Effect.gen(function* () {
            const stop = yield* Ref.get(declined);
            const asked = stop ? Effect.succeed(StackOutcome.NotAsked()) : one(next);
            const outcome = yield* asked;

            yield* Ref.set(declined, stop || StackOutcome.$is("Declined")(outcome));

            return { stack: next.stack, outcome };
          }),
        { concurrency: 1 },
      );
    }, Effect.provideContext(services));

    const protectDatabase: DestroyerService["protectDatabase"] = ({ deletion, deadline }) =>
      Option.match(deletion.scope.database, {
        onNone: () => Effect.succeed("none" as const),
        onSome: ({ name, organization }) =>
          protection.protect({ organization, database: name }).pipe(
            Effect.mapError(({ message }) => ProtectionUnconfirmed.make({ database: name, organization, message })),
            Effect.timeoutOrElse({
              duration: deadline,
              orElse: () =>
                Effect.fail(
                  ProtectionUnconfirmed.make({
                    database: name,
                    organization,
                    message: `PlanetScale did not answer within ${Duration.format(deadline)}`,
                  }),
                ),
            }),
          ),
      });

    return { prepareStage, prepareProduction, apply, protectDatabase } satisfies DestroyerService;
  });

  static readonly layerWith = <ROut>(options: Parameters<typeof Destroyer.make<ROut>>[0]) =>
    Layer.effect(this, this.make(options));
}
