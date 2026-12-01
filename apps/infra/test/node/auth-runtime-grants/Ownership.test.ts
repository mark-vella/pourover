import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { Credentials } from "@distilled.cloud/planetscale/Credentials";
import { assert, describe, expect, it } from "@effect/vitest";

import type { BranchTarget, LedgerEntry } from "../../auth-grants-probe/Roles.ts";
import { ProbeTeardownFailed, Unclassified } from "../../auth-grants-probe/Teardown.ts";
import { InventoryFailed } from "../../auth-hyperdrive-rotation/Inventory.ts";
import { FixtureRemains } from "../../auth-hyperdrive-rotation/Lifecycle.ts";
import { FixtureCollision, StageOccupied, grantsOwnership } from "../../auth-runtime-grants/Ownership.ts";
import { fixtureDatabases } from "../../fixtureDatabases.ts";

class DeployFailed extends Schema.TaggedError<DeployFailed, { readonly brand: unique symbol }>()(
  "Synthetic.DeployFailed",
  { step: Schema.String },
) {}

class DestroyFailed extends Schema.TaggedError<DestroyFailed, { readonly brand: unique symbol }>()(
  "Synthetic.DestroyFailed",
  { step: Schema.String },
) {}

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const prefix = "pvruntimegrants-grantsdatabase";

const target: BranchTarget = { organization: "synthetic-org", database: `${prefix}-g1`, branch: "main" };

const neighbour = "legacy-pvruntimegrants-grantsdatabase-archive";

const counted = (names: ReadonlyArray<string>, totalCount: number) => ({
  type: "list",
  current_page: 1,
  per_page: 100,
  next_page: null,
  next_page_url: null,
  prev_page: null,
  prev_page_url: null,
  total_count: totalCount,
  total_pages: totalCount === 0 ? 0 : 1,
  data: Array.map(names, (name) => ({ id: `db-${name}`, name })),
});

type Options = {
  readonly deploy: "succeeds" | "fails before outputs" | "fails before the database";
  readonly destroy: "succeeds" | "fails";
  readonly stage: ReadonlyArray<string>;
};

const succeeding: Options = { deploy: "succeeds", destroy: "succeeds", stage: [] };

const syntheticAccount = Effect.fnUntraced(function* (persisted: ReadonlyArray<string>, options: Options) {
  const databases = yield* Ref.make(persisted);
  const stage = yield* Ref.make(options.stage);
  const contradictory = yield* Ref.make(false);
  const evidenceFails = yield* Ref.make(false);
  const calls = yield* Ref.make<ReadonlyArray<string>>([]);
  const ledger = yield* Ref.make<ReadonlyArray<LedgerEntry>>([]);
  const call = (name: string) => Ref.update(calls, (all) => [...all, name]);

  const planetscale = HttpClient.make((request, url) =>
    Effect.gen(function* () {
      const names = yield* Ref.get(databases);
      const fault = yield* Ref.get(contradictory);
      const query = url.searchParams.get("q") ?? "";
      const matching = Array.filter(names, (name) => String.includes(query)(name));
      const served = fault ? counted([], 1) : counted(matching, matching.length);

      // The fake encodes only listings it builds itself, so a failed encode is a defect of the fake.
      const body = yield* encodeJson(served).pipe(Effect.orDie);

      return HttpClientResponse.fromWeb(request, new Response(body, { status: 200 }));
    }),
  );

  const ownership = grantsOwnership(
    {
      stageResources: call("stage state").pipe(Effect.andThen(Ref.get(stage))),
      organization: call("organization").pipe(Effect.as(target.organization)),
      fixtureDatabases: (organization) =>
        call(`list ${organization}`).pipe(
          Effect.andThen(fixtureDatabases(organization, prefix)),
          Effect.provideService(
            Credentials,
            Effect.succeed({
              type: "oauth" as const,
              accessToken: Redacted.make("synthetic-token"),
              organization,
              apiBaseUrl: "https://planetscale.example/v1",
            }),
          ),
          Effect.provideService(HttpClient.HttpClient, planetscale),
        ),
      deploy: Effect.gen(function* () {
        yield* call("deploy");
        yield* Ref.update(stage, (resources) => [...resources, "AuthRuntimeLogin"]);

        if (options.deploy === "fails before the database") {
          return yield* DeployFailed.make({ step: "database" });
        }

        yield* Ref.update(databases, (names) => [...names, target.database]);

        return yield* options.deploy === "fails before outputs"
          ? Effect.fail(DeployFailed.make({ step: "grants" }))
          : Effect.succeed({ target });
      }),
      destroy: Effect.gen(function* () {
        yield* call("destroy");

        if (options.destroy === "fails") {
          return yield* DestroyFailed.make({ step: "database" });
        }

        yield* Ref.update(databases, (names) => Array.filter(names, (name) => name !== target.database));

        return yield* Ref.set(stage, []);
      }),
      cleanupAdmin: () => Effect.die("This synthetic fixture records no temporary administrators."),
      awaitDatabaseAbsence: (seen) => call(`await absence ${seen.database}`).pipe(Effect.as("NotFound" as const)),
    },
    ledger,
  );

  const observations = FileSystem.makeNoop({
    makeDirectory: () => Effect.void,
    writeFileString: () =>
      Ref.get(evidenceFails).pipe(
        Effect.flatMap((fails) =>
          fails
            ? Effect.fail(
                PlatformError.badArgument({ module: "FileSystem", method: "writeFileString", description: "full" }),
              )
            : Effect.void,
        ),
      ),
  });

  const provided = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
    effect.pipe(Effect.provideService(FileSystem.FileSystem, observations));

  return {
    databases: Ref.get(databases),
    stage: Ref.get(stage),
    calls: Ref.get(calls),
    contradictory,
    evidenceFails,
    start: provided(ownership.start),
    settle: provided(ownership.settle),
  };
});

const failuresOf = <A, E>(exit: Exit.Exit<A, E>) =>
  Exit.isFailure(exit)
    ? Function.pipe(
        exit.cause.reasons,
        Array.filter(Cause.isFailReason),
        Array.map(({ error }) => error),
      )
    : [];

describe("G1 grants fixture ownership", () => {
  it.layer(Path.layer)((withPath) => {
    withPath.effect("deploys into an empty stage and prefix, destroys what it deployed and settles", () =>
      Effect.gen(function* () {
        const account = yield* syntheticAccount([neighbour], succeeding);

        const started = yield* account.start;
        const settled = yield* account.settle;
        const databases = yield* account.databases;
        const stage = yield* account.stage;
        const calls = yield* account.calls;

        expect(started).toStrictEqual({ target });
        expect(settled).toBe("settled");
        expect(databases).toStrictEqual([neighbour]);
        expect(stage).toStrictEqual([]);
        expect(calls).toStrictEqual([
          "stage state",
          "organization",
          "list synthetic-org",
          "deploy",
          "destroy",
          `await absence ${target.database}`,
          "list synthetic-org",
        ]);
      }),
    );

    withPath.effect(
      "refuses a contradictory listing over a persisted database, then its collision, and never deploys or destroys",
      () =>
        Effect.gen(function* () {
          const account = yield* syntheticAccount([target.database, neighbour], succeeding);

          yield* Ref.set(account.contradictory, true);

          const uncertain = yield* Effect.flip(account.start);
          const unsettled = yield* account.settle;

          yield* Ref.set(account.contradictory, false);

          const collided = yield* Effect.flip(account.start);
          const settled = yield* account.settle;
          const databases = yield* account.databases;
          const calls = yield* account.calls;

          expect(uncertain).toStrictEqual(
            InventoryFailed.make({ operation: "list PlanetScale databases", status: 200, phase: "pagination" }),
          );
          expect(unsettled).toBe("not started");
          expect(collided).toStrictEqual(FixtureCollision.make({ databases: [target.database] }));
          expect(settled).toBe("not started");
          expect(databases).toStrictEqual([target.database, neighbour]);
          expect(calls).toStrictEqual([
            "stage state",
            "organization",
            "list synthetic-org",
            "stage state",
            "organization",
            "list synthetic-org",
          ]);
        }),
    );

    withPath.effect("refuses an occupied stage before listing, deploying or destroying, and keeps its state", () =>
      Effect.gen(function* () {
        const account = yield* syntheticAccount([target.database], { ...succeeding, stage: ["AuthRuntimeLogin"] });

        yield* Ref.set(account.contradictory, true);

        const refused = yield* Effect.flip(account.start);
        const settled = yield* account.settle;
        const databases = yield* account.databases;
        const stage = yield* account.stage;
        const calls = yield* account.calls;

        expect(refused).toStrictEqual(StageOccupied.make({ resources: ["AuthRuntimeLogin"] }));
        expect(settled).toBe("not started");
        expect(databases).toStrictEqual([target.database]);
        expect(stage).toStrictEqual(["AuthRuntimeLogin"]);
        expect(calls).toStrictEqual(["stage state"]);
      }),
    );

    withPath.effect("destroys a deploy that returned no outputs, through the database it created", () =>
      Effect.gen(function* () {
        const account = yield* syntheticAccount([neighbour], { ...succeeding, deploy: "fails before outputs" });

        const deployFailed = yield* Effect.flip(account.start);
        const settled = yield* account.settle;
        const databases = yield* account.databases;
        const stage = yield* account.stage;
        const calls = yield* account.calls;

        expect(deployFailed).toStrictEqual(DeployFailed.make({ step: "grants" }));
        expect(settled).toBe("settled");
        expect(databases).toStrictEqual([neighbour]);
        expect(stage).toStrictEqual([]);
        expect(calls).toStrictEqual([
          "stage state",
          "organization",
          "list synthetic-org",
          "deploy",
          "list synthetic-org",
          "destroy",
          `await absence ${target.database}`,
          "list synthetic-org",
        ]);
      }),
    );

    withPath.effect(
      "destroys from Alchemy state when the deploy failed before any database, and keeps that failure",
      () =>
        Effect.gen(function* () {
          const account = yield* syntheticAccount([], { ...succeeding, deploy: "fails before the database" });

          const deployFailed = yield* Effect.flip(account.start);
          const settled = yield* Effect.exit(account.settle);
          const stage = yield* account.stage;
          const calls = yield* account.calls;

          expect(deployFailed).toStrictEqual(DeployFailed.make({ step: "database" }));
          expect(failuresOf(settled)).toStrictEqual([
            ProbeTeardownFailed.make({
              failures: [
                { step: "setup", failure: Unclassified.make({ kind: "Fail", tag: "Synthetic.DeployFailed" }) },
              ],
            }),
          ]);
          expect(stage).toStrictEqual([]);
          expect(calls).toStrictEqual([
            "stage state",
            "organization",
            "list synthetic-org",
            "deploy",
            "list synthetic-org",
            "destroy",
            "list synthetic-org",
          ]);
        }),
    );

    withPath.effect("keeps a failed destroy and the database it left beside the failed deploy", () =>
      Effect.gen(function* () {
        const account = yield* syntheticAccount([], { deploy: "fails before outputs", destroy: "fails", stage: [] });

        yield* Effect.flip(account.start);

        const settled = yield* Effect.exit(account.settle);
        const databases = yield* account.databases;

        expect(failuresOf(settled)).toStrictEqual([
          ProbeTeardownFailed.make({
            failures: [
              { step: "destroy fixture", failure: Unclassified.make({ kind: "Fail", tag: "Synthetic.DestroyFailed" }) },
            ],
          }),
          FixtureRemains.make({ resources: [target.database] }),
        ]);
        expect(databases).toStrictEqual([target.database]);
      }),
    );

    withPath.effect("keeps evidence failures beside the failed deploy and still destroys", () =>
      Effect.gen(function* () {
        const account = yield* syntheticAccount([], { ...succeeding, deploy: "fails before the database" });

        yield* Effect.flip(account.start);
        yield* Ref.set(account.evidenceFails, true);

        const settled = yield* Effect.exit(account.settle);
        const stage = yield* account.stage;
        const failures = failuresOf(settled);

        assert(failures.length === 1 && Schema.is(ProbeTeardownFailed)(failures[0]));

        const steps = Array.map(failures[0].failures, ({ step }) => step);

        expect(steps[0]).toBe("setup");
        expect(steps).toContain("observe fixture database absence not observed");
        expect(stage).toStrictEqual([]);
        expect(steps).toContain("observe teardown failures");
      }),
    );
  });
});
