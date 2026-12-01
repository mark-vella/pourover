import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import { GrantConflict, GrantVerificationFailed } from "@pourover/backend/auth/AuthRuntimeGrants";

import { observe } from "../auth-grants-probe/observe.ts";
import type { BranchTarget, Ledger, LedgerEntry, RoleAbsence } from "../auth-grants-probe/Roles.ts";
import { type SetupOutcome, recordSetup, retention, teardown } from "../auth-grants-probe/Teardown.ts";
import { type Deployment, settleOwned } from "../auth-hyperdrive-rotation/Lifecycle.ts";

export type Ports<
  Deployed,
  EStage,
  EAccount,
  EList,
  EDeploy,
  EDestroy,
  ECleanup,
  EAbsence,
  RStage,
  RAccount,
  RList,
  RDeploy,
  RDestroy,
  RCleanup,
  RAbsence,
> = {
  readonly stageResources: Effect.Effect<ReadonlyArray<string>, EStage, RStage>;
  readonly organization: Effect.Effect<string, EAccount, RAccount>;
  readonly fixtureDatabases: (organization: string) => Effect.Effect<ReadonlyArray<string>, EList, RList>;
  readonly deploy: Effect.Effect<Deployed, EDeploy, RDeploy>;
  readonly destroy: Effect.Effect<unknown, EDestroy, RDestroy>;
  readonly cleanupAdmin: (target: BranchTarget, entry: LedgerEntry) => Effect.Effect<RoleAbsence, ECleanup, RCleanup>;
  readonly awaitDatabaseAbsence: (target: BranchTarget) => Effect.Effect<"NotFound", EAbsence, RAbsence>;
};

export class StageOccupied extends Schema.TaggedError<StageOccupied, { readonly brand: unique symbol }>()(
  "Grants.StageOccupied",
  { resources: Schema.Array(Schema.String) },
) {}

export class FixtureCollision extends Schema.TaggedError<FixtureCollision, { readonly brand: unique symbol }>()(
  "Grants.FixtureCollision",
  { databases: Schema.Array(Schema.String) },
) {}

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const WithFindings = Schema.Union([GrantConflict, GrantVerificationFailed]);

export const failureOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isSuccess(exit)
    ? "succeeded"
    : Option.getOrElse(
        Option.map(Exit.findErrorOption(exit), (error) =>
          Option.match(Schema.decodeUnknownOption(WithFindings)(error), {
            onSome: ({ _tag, findings }) => `${_tag} ${Array.join(findings, " ")}`,
            onNone: () =>
              Predicate.hasProperty(error, "_tag") && Predicate.isString(error._tag) ? error._tag : "untagged",
          }),
        ),
        () => "defect",
      );

export const note = (message: string, details: string) => observe(`G1 cloud: ${message}`, details);

const targetOf = (deployed: { readonly target: BranchTarget }): BranchTarget => ({
  organization: deployed.target.organization,
  database: deployed.target.database,
  branch: deployed.target.branch,
});

export const grantsOwnership = <
  Deployed extends { readonly target: BranchTarget },
  EStage,
  EAccount,
  EList,
  EDeploy,
  EDestroy,
  ECleanup,
  EAbsence,
  RStage,
  RAccount,
  RList,
  RDeploy,
  RDestroy,
  RCleanup,
  RAbsence,
>(
  ports: Ports<
    Deployed,
    EStage,
    EAccount,
    EList,
    EDeploy,
    EDestroy,
    ECleanup,
    EAbsence,
    RStage,
    RAccount,
    RList,
    RDeploy,
    RDestroy,
    RCleanup,
    RAbsence
  >,
  ledger: Ledger,
) => {
  const deployment: Deployment = Ref.makeUnsafe<"not started" | "started">("not started");
  const setup: SetupOutcome<Deployed, EDeploy> = Ref.makeUnsafe(Option.none());
  const admitted = Ref.makeUnsafe(Option.none<string>());

  const admit = Effect.gen(function* () {
    const persisted = yield* ports.stageResources;

    yield* encodeJson({ resources: persisted }).pipe(
      Effect.orDie,
      Effect.flatMap((details) => note("stage state before deploy", details)),
    );

    if (persisted.length > 0) {
      return yield* StageOccupied.make({ resources: persisted });
    }

    const organization = yield* ports.organization;
    const databases = yield* ports.fixtureDatabases(organization);

    yield* encodeJson({ organization, fixtureDatabases: databases }).pipe(
      Effect.orDie,
      Effect.flatMap((details) => note("baseline before deploy", details)),
    );

    if (databases.length > 0) {
      return yield* FixtureCollision.make({ databases });
    }

    yield* Ref.set(admitted, Option.some(organization));

    return organization;
  });

  const start = Effect.gen(function* () {
    yield* admit;
    yield* Ref.set(deployment, "started");

    return yield* recordSetup(setup)(ports.deploy).pipe(
      Effect.onError((cause) =>
        encodeJson({ failure: cause.pipe(Exit.failCause, failureOf) }).pipe(
          Effect.orDie,
          Effect.flatMap((details) => note("initial deploy failed", details)),
          Effect.ignore,
        ),
      ),
    );
  });

  const listed = Ref.get(admitted).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.die("No empty baseline was admitted; absence cannot be compared."),
        onSome: ports.fixtureDatabases,
      }),
    ),
  );

  const teardownTarget = Effect.gen(function* () {
    const outcome = yield* Ref.get(setup);

    if (Option.isSome(outcome) && Exit.isSuccess(outcome.value)) {
      return Option.some(Exit.succeed(targetOf(outcome.value.value)));
    }

    const organization = yield* Ref.get(admitted);
    const found = yield* Effect.exit(listed);
    const created = Exit.isSuccess(found) ? found.value : [];

    yield* encodeJson({ setup: Option.map(outcome, Exit.isSuccess), created, listed: Exit.isSuccess(found) }).pipe(
      Effect.orDie,
      Effect.flatMap((details) => note("teardown target discovery", details)),
    );

    const [database, ...others] = created;

    return database !== undefined && others.length === 0 && Option.isSome(organization)
      ? Option.some(Exit.succeed({ organization: organization.value, database, branch: "main" }))
      : Option.map(outcome, Exit.map(targetOf));
  });

  const settle = Effect.gen(function* () {
    const keep = yield* retention;

    const reclaimed = teardownTarget.pipe(
      Effect.catchCause(() => Ref.get(setup).pipe(Effect.map(Option.map(Exit.map(targetOf))))),
      Effect.flatMap((target) =>
        teardown(target, keep, ledger, {
          cleanupAdmin: ports.cleanupAdmin,
          destroyFixture: Effect.asVoid(ports.destroy),
          awaitDatabaseAbsence: ports.awaitDatabaseAbsence,
        }),
      ),
    );

    const remaining = listed.pipe(
      Effect.tap((names) =>
        encodeJson({ remaining: names }).pipe(
          Effect.orDie,
          Effect.flatMap((details) => note("teardown result", details)),
          Effect.ignore,
        ),
      ),
    );

    return yield* settleOwned(deployment, reclaimed, remaining);
  });

  return { start, settle };
};
