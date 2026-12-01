import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import { observe } from "../auth-grants-probe/observe.ts";
import type { BranchTarget, Ledger, LedgerEntry } from "../auth-grants-probe/Roles.ts";
import { type Retention, type SetupOutcome, retention, teardown } from "../auth-grants-probe/Teardown.ts";
import { type Targets, cloudflareInventoryFor, remainingCloudflare } from "../auth-hyperdrive-rotation/Inventory.ts";
import {
  type Baseline,
  type Deployment,
  FixtureRemains,
  settleOwned,
  startOwned,
} from "../auth-hyperdrive-rotation/Lifecycle.ts";

// Alchemy starts a generated physical name with the stack name, lowercased where the service requires it
// (`alchemy/src/PhysicalName.ts:61-68`).
export const physicalPrefix = "pvserving";

type CloudflareServices = Effect.Services<ReturnType<typeof cloudflareInventoryFor>>;

export type Ports<
  Deployed,
  EStage,
  EAccount,
  EList,
  EDeploy,
  EDestroy,
  EAbsence,
  RStage,
  RAccount,
  RList,
  RDeploy,
  RDestroy,
  RAbsence,
  RCloudflare,
> = {
  readonly stageResources: Effect.Effect<ReadonlyArray<string>, EStage, RStage>;
  readonly organization: Effect.Effect<string, EAccount, RAccount>;
  readonly fixtureDatabases: (organization: string) => Effect.Effect<ReadonlyArray<string>, EList, RList>;
  readonly cloudflare: <A, E>(effect: Effect.Effect<A, E, CloudflareServices>) => Effect.Effect<A, E, RCloudflare>;
  readonly deploy: Effect.Effect<Deployed, EDeploy, RDeploy>;
  readonly destroy: Effect.Effect<unknown, EDestroy, RDestroy>;
  readonly awaitDatabaseAbsence: (target: BranchTarget) => Effect.Effect<"NotFound", EAbsence, RAbsence>;
};

export class StageOccupied extends Schema.TaggedError<StageOccupied, { readonly brand: unique symbol }>()(
  "Serving.StageOccupied",
  { resources: Schema.Array(Schema.String) },
) {}

export type Owned = {
  readonly target: BranchTarget;
  readonly workers: Readonly<globalThis.Record<string, string>>;
  readonly hyperdrive: { readonly id: string };
};

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const note = (message: string, details: Readonly<globalThis.Record<string, Schema.Json>>) =>
  encodeJson(details).pipe(
    Effect.orDie,
    Effect.flatMap((text) => observe(`G2serve: ${message}`, text)),
  );

const failureOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isSuccess(exit)
    ? "succeeded"
    : Option.getOrElse(
        Option.map(Exit.findErrorOption(exit), (error) =>
          Predicate.hasProperty(error, "_tag") && Predicate.isString(error._tag) ? error._tag : "untagged",
        ),
        () => "defect",
      );

const targetOf = (deployed: Owned): BranchTarget => ({
  organization: deployed.target.organization,
  database: deployed.target.database,
  branch: deployed.target.branch,
});

const seenTargets = (inventory: Baseline["cloudflare"]): Targets => ({
  scripts: new Set(inventory.scripts),
  hyperdrives: new Set(Array.map(inventory.hyperdrives, ({ id }) => id)),
});

const union = (left: Targets, right: Targets): Targets => ({
  scripts: new Set([...left.scripts, ...right.scripts]),
  hyperdrives: new Set([...left.hyperdrives, ...right.hyperdrives]),
});

export const servingOwnership = <
  Deployed extends Owned,
  EStage,
  EAccount,
  EList,
  EDeploy,
  EDestroy,
  EAbsence,
  RStage,
  RAccount,
  RList,
  RDeploy,
  RDestroy,
  RAbsence,
  RCloudflare,
>(
  ports: Ports<
    Deployed,
    EStage,
    EAccount,
    EList,
    EDeploy,
    EDestroy,
    EAbsence,
    RStage,
    RAccount,
    RList,
    RDeploy,
    RDestroy,
    RAbsence,
    RCloudflare
  >,
) => {
  const deployment: Deployment = Ref.makeUnsafe<"not started" | "started">("not started");
  const setup: SetupOutcome<Deployed, EDeploy> = Ref.makeUnsafe(Option.none());
  const baseline = Ref.makeUnsafe(Option.none<Baseline>());
  const targets = Ref.makeUnsafe<Targets>({ scripts: new Set(), hyperdrives: new Set() });

  const ledger: Ledger = Ref.makeUnsafe<ReadonlyArray<LedgerEntry>>([]);

  const inventory = Effect.fnUntraced(function* (label: string) {
    const found = yield* ports.cloudflare(cloudflareInventoryFor(physicalPrefix));

    yield* Ref.update(targets, (seen) => union(seen, seenTargets(found)));
    yield* note(`cloudflare inventory ${label}`, found);

    return found;
  });

  const baselineBeforeDeploy = Effect.gen(function* () {
    const persisted = yield* ports.stageResources;

    yield* note("stage state before deploy", { resources: persisted });

    if (persisted.length > 0) {
      return yield* StageOccupied.make({ resources: persisted });
    }

    const organization = yield* ports.organization;
    const databases = yield* ports.fixtureDatabases(organization);
    const cloudflare = yield* inventory("baseline before deploy");
    const recorded = { organization, databases, cloudflare };

    yield* Ref.set(baseline, Option.some(recorded));
    yield* note("baseline before deploy", { organization, fixtureDatabases: databases });

    return recorded;
  });

  const deployed = (outputs: Deployed) =>
    Ref.update(targets, (seen) =>
      union(seen, {
        scripts: new Set(Record.values(outputs.workers)),
        hyperdrives: new Set([outputs.hyperdrive.id]),
      }),
    ).pipe(
      Effect.andThen(
        note("deploy", { target: targetOf(outputs), workers: outputs.workers, hyperdrive: outputs.hyperdrive.id }),
      ),
    );

  const start = Effect.gen(function* () {
    const owned = yield* startOwned(
      deployment,
      setup,
      baselineBeforeDeploy,
      ports.deploy.pipe(
        Effect.onError((cause) =>
          note("deploy failed", { failure: cause.pipe(Exit.failCause, failureOf) }).pipe(Effect.ignore),
        ),
      ),
    );

    yield* deployed(owned.deployed);
    yield* inventory("after deploy");

    return owned;
  });

  const fixtureDatabasesSince = (before: Baseline) =>
    ports
      .fixtureDatabases(before.organization)
      .pipe(Effect.map((names) => Array.filter(names, (name) => !before.databases.includes(name))));

  const teardownTarget = Effect.gen(function* () {
    const before = yield* Ref.get(baseline);
    const outcome = yield* Ref.get(setup);

    if (Option.isNone(before)) {
      return Option.map(outcome, Exit.map(targetOf));
    }

    const found = yield* Effect.exit(fixtureDatabasesSince(before.value));
    const created = Exit.isSuccess(found) ? found.value : [];

    yield* note("teardown target discovery", {
      setup: Option.getOrNull(Option.map(outcome, Exit.isSuccess)),
      created,
      listed: Exit.isSuccess(found),
    });

    const [database, ...others] = created;

    return database !== undefined && others.length === 0
      ? Option.some(Exit.succeed({ organization: before.value.organization, database, branch: "main" }))
      : Option.map(outcome, Exit.map(targetOf));
  });

  const remaining = Effect.fnUntraced(function* (keep: Retention) {
    const seen = yield* Ref.get(targets);

    const databases = yield* Ref.get(baseline).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.die("No baseline was recorded; absence cannot be compared."),
          onSome: fixtureDatabasesSince,
        }),
      ),
      Effect.exit,
    );

    const cloudflare = yield* Effect.exit(ports.cloudflare(remainingCloudflare(seen, physicalPrefix)));

    yield* note("teardown result", {
      remainingDatabases: Exit.isSuccess(databases) ? databases.value : failureOf(databases),
      cloudflare: Exit.isSuccess(cloudflare) ? cloudflare.value : failureOf(cloudflare),
    }).pipe(Effect.ignore);

    const leftoverDatabases = Exit.isSuccess(databases) ? Array.map(databases.value, (name) => `database ${name}`) : [];

    const leftoverCloudflare =
      keep === "destroy" && Exit.isSuccess(cloudflare)
        ? Array.map(cloudflare.value.leftover, (id) => `cloudflare ${id}`)
        : [];

    const leftover = [...leftoverDatabases, ...leftoverCloudflare];

    const failures = Cause.combine(
      Exit.isFailure(databases) ? databases.cause : Cause.empty,
      Exit.isFailure(cloudflare) ? cloudflare.cause : Cause.empty,
    );

    if (failures.reasons.length > 0) {
      return yield* Effect.failCause(
        leftover.length > 0
          ? Cause.combine(failures, Cause.fail(FixtureRemains.make({ resources: leftover })))
          : failures,
      );
    }

    return leftover;
  });

  const settle = Effect.gen(function* () {
    const keep = yield* retention;

    const reclaimed = teardownTarget.pipe(
      Effect.catchCause(() => Ref.get(setup).pipe(Effect.map(Option.map(Exit.map(targetOf))))),
      Effect.flatMap((target) =>
        teardown(target, keep, ledger, {
          cleanupAdmin: () => Effect.die("This fixture records no temporary administrators."),
          destroyFixture: Effect.asVoid(ports.destroy),
          awaitDatabaseAbsence: ports.awaitDatabaseAbsence,
        }),
      ),
      Effect.onExit((exit) => note("teardown", { teardown: failureOf(exit) }).pipe(Effect.ignore)),
    );

    const settled = yield* settleOwned(deployment, reclaimed, remaining(keep));

    yield* note("teardown ownership", { settled });

    return settled;
  });

  return { start, settle, deployment, targets: Ref.get(targets) };
};
