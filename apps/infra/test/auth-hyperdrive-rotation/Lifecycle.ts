import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import { type SetupOutcome, recordSetup } from "../auth-grants-probe/Teardown.ts";
import type { Inventory } from "./Inventory.ts";
import { RunId } from "./Probe.ts";

export type Deployment = Ref.Ref<"not started" | "started">;

export type Baseline = {
  readonly organization: string;
  readonly databases: ReadonlyArray<string>;
  readonly cloudflare: Inventory;
};

export class FixtureCollision extends Schema.TaggedError<FixtureCollision, { readonly brand: unique symbol }>()(
  "Rotation.FixtureCollision",
  {
    databases: Schema.Array(Schema.String),
    scripts: Schema.Array(Schema.String),
    hyperdrives: Schema.Array(Schema.String),
    namespaces: Schema.Array(Schema.String),
  },
) {}

export class FixtureRemains extends Schema.TaggedError<FixtureRemains, { readonly brand: unique symbol }>()(
  "Rotation.FixtureRemains",
  { resources: Schema.Array(Schema.String) },
) {}

export class StageOccupied extends Schema.TaggedError<StageOccupied, { readonly brand: unique symbol }>()(
  "Rotation.StageOccupied",
  { resources: Schema.Array(Schema.String) },
) {}

export const readBaseline = Effect.fnUntraced(function* <
  EStage,
  EOrg,
  EDatabases,
  ECloud,
  RStage,
  ROrg,
  RDatabases,
  RCloud,
>(ports: {
  readonly stageResources: Effect.Effect<ReadonlyArray<string>, EStage, RStage>;
  readonly organization: Effect.Effect<string, EOrg, ROrg>;
  readonly databases: (organization: string) => Effect.Effect<ReadonlyArray<string>, EDatabases, RDatabases>;
  readonly cloudflare: Effect.Effect<Inventory, ECloud, RCloud>;
}) {
  const resources = yield* ports.stageResources;

  if (resources.length > 0) {
    return yield* StageOccupied.make({ resources });
  }

  const organization = yield* ports.organization;
  const databases = yield* ports.databases(organization);
  const cloudflare = yield* ports.cloudflare;

  return { organization, databases, cloudflare };
});

const decodeRunId = Schema.decodeUnknownEffect(RunId);

const runIdAt = (millis: number) => decodeRunId(millis.toString(36)).pipe(Effect.orDie);

const refuseCollision = ({ databases, cloudflare }: Baseline) => {
  const collision = FixtureCollision.make({
    databases,
    scripts: cloudflare.scripts,
    hyperdrives: Array.map(cloudflare.hyperdrives, ({ id }) => id),
    namespaces: Array.map(cloudflare.namespaces, ({ id }) => id),
  });

  const found = Array.some(
    [collision.databases, collision.scripts, collision.hyperdrives, collision.namespaces],
    (names) => names.length > 0,
  );

  return found ? Effect.fail(collision) : Effect.void;
};

export const startOwned = Effect.fnUntraced(function* <A, E, R, EBaseline, RBaseline>(
  deployment: Deployment,
  setup: SetupOutcome<A, E>,
  baseline: Effect.Effect<Baseline, EBaseline, RBaseline>,
  deploy: Effect.Effect<A, E, R>,
) {
  const startedAt = yield* Clock.currentTimeMillis;
  const runId = yield* runIdAt(startedAt);
  const before = yield* baseline;

  yield* refuseCollision(before);
  yield* Ref.set(deployment, "started");

  const deployed = yield* recordSetup(setup)(deploy);

  return { runId, baseline: before, deployed };
});

export const settleOwned = Effect.fnUntraced(function* <ETeardown, RTeardown, ERemaining, RRemaining>(
  deployment: Deployment,
  teardown: Effect.Effect<void, ETeardown, RTeardown>,
  remaining: Effect.Effect<ReadonlyArray<string>, ERemaining, RRemaining>,
) {
  const owned = yield* Ref.get(deployment);

  if (owned === "not started") {
    return owned;
  }

  const torn = yield* Effect.exit(teardown);
  const left = yield* Effect.exit(remaining);

  const leftover =
    Exit.isSuccess(left) && left.value.length > 0
      ? Cause.fail(FixtureRemains.make({ resources: left.value }))
      : Cause.empty;

  const failures = Cause.combine(
    Cause.combine(Exit.isFailure(torn) ? torn.cause : Cause.empty, Exit.isFailure(left) ? left.cause : Cause.empty),
    leftover,
  );

  if (failures.reasons.length > 0) {
    return yield* Effect.failCause(failures);
  }

  return "settled" as const;
});

export const requireGate = (gates: Ref.Ref<number>, gate: number) =>
  Ref.get(gates).pipe(
    Effect.flatMap((passed) =>
      passed >= gate ? Effect.void : Effect.die(`Gate ${gate} has not passed; this dependent gate does not run.`),
    ),
  );

export const passGate = (gates: Ref.Ref<number>, gate: number) => Ref.set(gates, gate);
