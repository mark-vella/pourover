import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { InventoryFailed, TargetsRemain } from "./Inventory.ts";
import { ControlFailed } from "./Probe.ts";

export type Inventory = {
  readonly scripts: ReadonlyArray<string>;
  readonly namespaces: ReadonlyArray<{ readonly id: string; readonly name: string; readonly script: string | null }>;
  readonly stateResources: ReadonlyArray<string>;
};

export class BaselineCollision extends Schema.TaggedError<BaselineCollision, { readonly brand: unique symbol }>()(
  "BaselineCollision",
  {
    owned: Schema.Array(Schema.String),
  },
) {}

class TelemetryExportEnabled extends Schema.TaggedError<TelemetryExportEnabled, { readonly brand: unique symbol }>()(
  "TelemetryExportEnabled",
  {},
) {}

/** The owned work ran past its budget and was interrupted, so cleanup still had time before the test's timeout. */
export class WorkOverBudget extends Schema.TaggedError<WorkOverBudget, { readonly brand: unique symbol }>()(
  "WorkOverBudget",
  {
    budgetMillis: Schema.Finite,
  },
) {}

const Stage = Schema.Literals(["work", "cleanup", "verify", "evidence"]);

type Stage = typeof Stage.Type;

const KnownFailure = Schema.Union([
  InventoryFailed,
  TargetsRemain,
  BaselineCollision,
  ControlFailed,
  TelemetryExportEnabled,
  WorkOverBudget,
]);

type KnownFailure = typeof KnownFailure.Type;

/* oxlint-disable effecttsgo/instance-of-schema -- class identity is the check: Schema.is accepts a foreign class with the same tag and fields, which must stay unknown (domain-placement-lifecycle.test.ts, "keep every failed stage and kind") */
const isKnown = (error: unknown): error is KnownFailure =>
  error instanceof InventoryFailed ||
  error instanceof TargetsRemain ||
  error instanceof BaselineCollision ||
  error instanceof ControlFailed ||
  error instanceof TelemetryExportEnabled ||
  error instanceof WorkOverBudget;
/* oxlint-enable effecttsgo/instance-of-schema */

const StageFailure = Schema.Struct({
  stage: Stage,
  kind: Schema.Literals(["failure", "defect", "interrupt"]),
  known: Schema.NullOr(KnownFailure),
});

export class OwnedRunFailed extends Schema.TaggedError<OwnedRunFailed, { readonly brand: unique symbol }>()(
  "OwnedRunFailed",
  {
    failed: Schema.Array(Stage),
    failures: Schema.Array(StageFailure),
  },
) {}

const failuresOf = (stage: Stage, cause: Cause.Cause<unknown>): ReadonlyArray<typeof StageFailure.Type> => {
  const reasons = Array.map(cause.reasons, (reason) =>
    Cause.isFailReason(reason)
      ? { stage, kind: "failure" as const, known: isKnown(reason.error) ? reason.error : null }
      : { stage, kind: Cause.isDieReason(reason) ? ("defect" as const) : ("interrupt" as const), known: null },
  );

  return Array.isReadonlyArrayNonEmpty(reasons) ? reasons : [{ stage, kind: "failure", known: null }];
};

const TELEMETRY_OPT_OUTS = ["ALCHEMY_TELEMETRY_DISABLED", "DO_NOT_TRACK", "NO_TRACK"];

/**
 * Alchemy's test deploy and destroy export their spans, failures included, to otel.alchemy.run unless one of these
 * variables is set (`alchemy/src/Telemetry/Layer.ts:54-60`, `Attributes.ts:122-134`).
 */
export const alchemyTelemetryOff = Effect.forEach(
  TELEMETRY_OPT_OUTS,
  (name) => Config.option(Config.String(name)).pipe(Effect.map(Option.exists((value) => value !== ""))),
  { concurrency: 1 },
).pipe(
  Effect.filterOrFail(
    (optOuts) => optOuts.includes(true),
    () => TelemetryExportEnabled.make({}),
  ),
  Effect.asVoid,
);

const ownedBy = (inventory: Inventory, prefix: string): ReadonlyArray<string> => [
  ...Function.pipe(
    inventory.scripts,
    Array.filter((name) => String.startsWith(prefix)(name)),
    Array.map((name) => `script:${name}`),
  ),
  ...Function.pipe(
    inventory.namespaces,
    Array.filter(
      ({ name, script }) =>
        String.startsWith(prefix)(name) || (Predicate.isNotNullish(script) && String.startsWith(prefix)(script)),
    ),
    Array.map(({ id }) => `namespace:${id}`),
  ),
  ...Array.map(inventory.stateResources, (fqn) => `state:${fqn}`),
];

export const requireAbsent = <E, R>(read: Effect.Effect<Inventory, E, R>, prefix: string) =>
  Effect.flatMap(read, (inventory) => {
    const owned = ownedBy(inventory, prefix);

    return Array.isReadonlyArrayNonEmpty(owned)
      ? Effect.fail(BaselineCollision.make({ owned }))
      : Effect.succeed(inventory);
  });

export interface OwnedRun<A, EB, EW, ED, EV, EE, R> {
  readonly baseline: Effect.Effect<Inventory, EB, R>;
  readonly started: Effect.Effect<void, never, R>;
  readonly work: Effect.Effect<A, EW, R>;
  /**
   * The longest `work` may run. Set it so that it, plus a measured destroy and verify, ends before the test's own
   * timeout: past that, `@effect/vitest` waits for cleanup only for the 10-second hook timeout.
   */
  readonly budget: Duration.Duration;
  readonly destroy: Effect.Effect<void, ED, R>;
  readonly verify: Effect.Effect<Inventory, EV, R>;
  readonly evidence: (outcome: {
    readonly work: Exit.Exit<A, EW | WorkOverBudget>;
    readonly cleanup: Exit.Exit<void, ED>;
    readonly verify: Exit.Exit<Inventory, EV>;
  }) => Effect.Effect<void, EE, R>;
}

/**
 * Runs owned cloud work: nothing after `baseline` runs unless it succeeds, so build it with `requireAbsent`.
 * Once started, `work` runs for at most `budget`, cleanup and verification always run, and every failure is reported
 * together.
 */
export const runOwned = <A, EB, EW, ED, EV, EE, R>(run: OwnedRun<A, EB, EW, ED, EV, EE, R>) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      yield* restore(run.baseline);
      yield* run.started;

      const work = yield* Effect.exit(
        restore(
          Effect.timeoutOrElse(run.work, {
            duration: run.budget,
            orElse: () => Effect.fail(WorkOverBudget.make({ budgetMillis: Duration.toMillis(run.budget) })),
          }),
        ),
      );

      const cleanup = yield* Effect.exit(run.destroy);
      const verify = yield* Effect.exit(run.verify);
      const evidence = yield* Effect.exit(run.evidence({ work, cleanup, verify }));

      const outcomes: ReadonlyArray<readonly [Stage, Exit.Exit<unknown, unknown>]> = [
        ["work", work],
        ["cleanup", cleanup],
        ["verify", verify],
        ["evidence", evidence],
      ];

      const failures = Array.flatMap(outcomes, ([stage, exit]) =>
        Exit.isFailure(exit) ? failuresOf(stage, exit.cause) : [],
      );

      if (Array.isReadonlyArrayNonEmpty(failures)) {
        return yield* OwnedRunFailed.make({
          failed: Array.flatMap(outcomes, ([stage, exit]) => (Exit.isFailure(exit) ? [stage] : [])),
          failures,
        });
      }

      return yield* work;
    }),
  );
