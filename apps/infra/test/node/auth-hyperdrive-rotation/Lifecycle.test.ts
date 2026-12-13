import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as TestClock from "effect/testing/TestClock";

import { assert, describe, expect, it } from "@effect/vitest";

import type { BranchTarget, LedgerEntry } from "../../auth-grants-probe/Roles.ts";
import * as Teardown from "../../auth-grants-probe/Teardown.ts";
import * as Inventory from "../../auth-hyperdrive-rotation/Inventory.ts";
import * as Lifecycle from "../../auth-hyperdrive-rotation/Lifecycle.ts";
import * as SyntheticCloudflare from "./SyntheticCloudflare.ts";

class DeployFailed extends Schema.TaggedError<DeployFailed, { readonly brand: unique symbol }>()(
  "Synthetic.DeployFailed",
  { step: Schema.String },
) {}

class StageReadFailed extends Schema.TaggedError<StageReadFailed, { readonly brand: unique symbol }>()(
  "Synthetic.StageReadFailed",
  {},
) {}

const target: BranchTarget = { organization: "synthetic-org", database: "pvrotation-db-g2rot", branch: "main" };

const fixtureResources: SyntheticCloudflare.Account = {
  scripts: ["pvrotation-auth-g2rot", "pvrotation-probe-g2rot"],
  hyperdrives: [{ id: "hd-fixture", name: "pvrotation-authhyperdrive-g2rot", user: "pscale_api_a" }],
  namespaces: [{ id: "kv-fixture", title: "pvrotation-mailrecords-g2rot" }],
};

const merge = (left: SyntheticCloudflare.Account, right: SyntheticCloudflare.Account): SyntheticCloudflare.Account => ({
  scripts: [...left.scripts, ...right.scripts],
  hyperdrives: [...left.hyperdrives, ...right.hyperdrives],
  namespaces: [...left.namespaces, ...right.namespaces],
});

const unrelated = merge(SyntheticCloudflare.unrelated, {
  scripts: [],
  hyperdrives: [],
  namespaces: [
    { id: "kv-a", title: "a" },
    { id: "kv-b", title: "b" },
  ],
});

const withoutFixture = (
  account: SyntheticCloudflare.Account,
  keep: ReadonlySet<string>,
): SyntheticCloudflare.Account => ({
  scripts: Array.filter(
    account.scripts,
    (name) => !Function.pipe(name, String.startsWith("pvrotation")) || keep.has(name),
  ),
  hyperdrives: Array.filter(
    account.hyperdrives,
    (hyperdrive) => !Function.pipe(hyperdrive.name, String.startsWith("pvrotation")) || keep.has(hyperdrive.id),
  ),
  namespaces: Array.filter(
    account.namespaces,
    (namespace) => !Function.pipe(namespace.title, String.startsWith("pvrotation")) || keep.has(namespace.id),
  ),
});

const observations = FileSystem.makeNoop({ makeDirectory: () => Effect.void, writeFileString: () => Effect.void });

type Persisted = {
  readonly account: SyntheticCloudflare.Account;
  readonly databases: ReadonlyArray<string>;
  readonly stage?: ReadonlyArray<string> | undefined;
};

const syntheticFixture = Effect.fnUntraced(function* (
  persisted: Persisted,
  options: {
    readonly deploy: "succeeds" | "fails";
    readonly destroyMisses: ReadonlySet<string>;
    readonly stageUnavailable?: boolean | undefined;
  },
) {
  const state = yield* Ref.make(persisted.account);
  const databases = yield* Ref.make(persisted.databases);
  const stageEntries = yield* Ref.make(persisted.stage ?? []);
  const inventoryReads = yield* Ref.make(0);
  const faults = yield* Ref.make<ReadonlyMap<string, SyntheticCloudflare.Fault>>(new Map());
  const deploys = yield* Ref.make(0);
  const destroys = yield* Ref.make(0);
  const deployment: Lifecycle.Deployment = yield* Ref.make<"not started" | "started">("not started");

  const setup: Teardown.SetupOutcome<BranchTarget, DeployFailed> = yield* Ref.make(
    Option.none<Exit.Exit<BranchTarget, DeployFailed>>(),
  );

  const ledger = yield* Ref.make<ReadonlyArray<LedgerEntry>>([]);
  const cloudflare = SyntheticCloudflare.withSyntheticCloudflare(state, faults);

  const deploy = Effect.gen(function* () {
    yield* Ref.update(deploys, (count) => count + 1);
    yield* Ref.update(stageEntries, (entries) => [...entries, "fixture-created"]);
    yield* Ref.update(databases, (names) => [...names, target.database]);
    yield* Ref.update(state, (account) => merge(account, fixtureResources));

    if (options.deploy === "fails") {
      return yield* DeployFailed.make({ step: "grants" });
    }

    return target;
  });

  const destroy = Effect.gen(function* () {
    yield* Ref.update(destroys, (count) => count + 1);
    yield* Ref.set(stageEntries, []);
    yield* Ref.update(databases, (names) => Array.filter(names, (name) => name !== target.database));
    yield* Ref.update(state, (account) => withoutFixture(account, options.destroyMisses));
  });

  const baseline = Lifecycle.readBaseline({
    stageResources: options.stageUnavailable === true ? Effect.fail(StageReadFailed.make({})) : Ref.get(stageEntries),
    organization: Effect.succeed(target.organization),
    databases: () =>
      Ref.get(databases).pipe(
        Effect.map((names) => Array.filter(names, (name) => Function.pipe(name, String.startsWith("pvrotation")))),
      ),
    cloudflare: Ref.update(inventoryReads, (count) => count + 1).pipe(
      Effect.andThen(Inventory.cloudflareInventory.pipe(cloudflare)),
    ),
  });

  const start = Lifecycle.startOwned(deployment, setup, baseline, deploy);

  const settle = Effect.gen(function* () {
    const outcome = yield* Ref.get(setup);

    return yield* Lifecycle.settleOwned(
      deployment,
      Teardown.teardown(outcome, "destroy", ledger, {
        cleanupAdmin: () => Effect.succeed("NotFound" as const),
        destroyFixture: destroy,
        awaitDatabaseAbsence: () => Effect.succeed("NotFound" as const),
      }).pipe(Effect.provideService(FileSystem.FileSystem, observations)),
      Inventory.remainingCloudflare({
        scripts: new Set(fixtureResources.scripts),
        hyperdrives: new Set(["hd-fixture"]),
      }).pipe(
        Effect.map((result) => result.leftover),
        cloudflare,
      ),
    );
  });

  const counts = Effect.all({ deploys: Ref.get(deploys), destroys: Ref.get(destroys) }, { concurrency: 1 });

  return { state, stageEntries, inventoryReads, faults, start, settle, counts };
});

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const servedPage = (page: Schema.Json) =>
  encodeJson(page).pipe(Effect.map((body): SyntheticCloudflare.Fault => ({ status: 200, body })));

const advertisesSecondPage = servedPage({
  success: true,
  messages: [SyntheticCloudflare.bodyCanary],
  result: [],
  result_info: { page: 1, per_page: 100, count: 0, total_pages: 2 },
});

const nothingOwned = { databases: [], scripts: [], hyperdrives: [], namespaces: [] };

const hiddenOnUnreadPage = [
  {
    operation: "list Workers scripts",
    served: "/workers/scripts",
    repeatedItem: { id: "acme-website-prod" },
    persistedOwned: { scripts: ["pvrotation-owned-page2"], hyperdrives: [], namespaces: [] },
    collision: Lifecycle.FixtureCollision.make({ ...nothingOwned, scripts: ["pvrotation-owned-page2"] }),
  },
  {
    operation: "list Hyperdrive configs",
    served: "/hyperdrive/configs?page=1&per_page=100",
    repeatedItem: {
      id: "hd-globex",
      name: "globex-app",
      origin: { host: "db.example", port: 5432, user: "globex" },
    },
    persistedOwned: {
      scripts: [],
      hyperdrives: [
        { id: "hd-other", name: "other-app", user: "other" },
        { id: "hd-owned-page2", name: "pvrotation-owned-page2", user: "synthetic_a" },
      ],
      namespaces: [],
    },
    collision: Lifecycle.FixtureCollision.make({ ...nothingOwned, hyperdrives: ["hd-owned-page2"] }),
  },
  {
    operation: "list KV namespaces",
    served: "/storage/kv/namespaces?page=1&per_page=100",
    repeatedItem: { id: "kv-demos", title: "demos-cache" },
    persistedOwned: {
      scripts: [],
      hyperdrives: [],
      namespaces: [{ id: "kv-owned-page2", title: "pvrotation-owned-page2" }],
    },
    collision: Lifecycle.FixtureCollision.make({ ...nothingOwned, namespaces: ["kv-owned-page2"] }),
  },
] as const;

describe("rotation fixture ownership", () => {
  it.layer(Path.layer)((withPath) => {
    for (const { name, resources } of [
      { name: "listed stage resources", resources: ["PvRotation/g2rot/ProbeCapability"] },
      { name: "replaced stage resources", resources: ["PvRotation/g2rot/replaced/OldLogin"] },
    ]) {
      withPath.effect(`refuses ${name} before inventory, deploy or destroy`, () =>
        Effect.gen(function* () {
          const fixture = yield* syntheticFixture(
            { account: unrelated, databases: [], stage: resources },
            { deploy: "succeeds", destroyMisses: new Set() },
          );

          const started = yield* Effect.exit(fixture.start);
          const settled = yield* fixture.settle;
          const counts = yield* fixture.counts;
          const kept = yield* Ref.get(fixture.stageEntries);
          const inventories = yield* Ref.get(fixture.inventoryReads);

          expect({
            outcome: Exit.isFailure(started) ? Cause.squash(started.cause) : "deployed",
            settled,
            counts,
            kept,
            inventories,
          }).toStrictEqual({
            outcome: Lifecycle.StageOccupied.make({ resources }),
            settled: "not started",
            counts: { deploys: 0, destroys: 0 },
            kept: resources,
            inventories: 0,
          });
        }),
      );
    }

    withPath.effect("refuses an unavailable stage read before inventory, deploy or destroy", () =>
      Effect.gen(function* () {
        const fixture = yield* syntheticFixture(
          { account: unrelated, databases: [] },
          { deploy: "succeeds", destroyMisses: new Set(), stageUnavailable: true },
        );

        const started = yield* Effect.exit(fixture.start);
        const settled = yield* fixture.settle;
        const counts = yield* fixture.counts;
        const inventories = yield* Ref.get(fixture.inventoryReads);

        expect({
          outcome: Exit.isFailure(started) ? Cause.squash(started.cause) : "deployed",
          settled,
          counts,
          inventories,
        }).toStrictEqual({
          outcome: StageReadFailed.make({}),
          settled: "not started",
          counts: { deploys: 0, destroys: 0 },
          inventories: 0,
        });
      }),
    );

    withPath.effect("refuses persisted fixture resources and neither deploys nor destroys them", () =>
      Effect.gen(function* () {
        const persisted = { account: merge(unrelated, fixtureResources), databases: [target.database] };

        const { state, start, settle, counts } = yield* syntheticFixture(persisted, {
          deploy: "succeeds",
          destroyMisses: new Set(),
        });

        const refused = yield* Effect.flip(start);
        const settled = yield* settle;

        expect(refused).toStrictEqual(
          Lifecycle.FixtureCollision.make({
            databases: [target.database],
            scripts: fixtureResources.scripts,
            hyperdrives: ["hd-fixture"],
            namespaces: ["kv-fixture"],
          }),
        );
        expect(settled).toBe("not started");
        const observedCounts = yield* counts;

        expect(observedCounts).toStrictEqual({ deploys: 0, destroys: 0 });
        const observedState = yield* Ref.get(state);

        expect(observedState).toStrictEqual(persisted.account);
      }),
    );

    withPath.effect("refuses after a failed inventory and neither deploys nor destroys", () =>
      Effect.gen(function* () {
        const persisted = { account: merge(unrelated, fixtureResources), databases: [] };

        const { state, faults, start, settle, counts } = yield* syntheticFixture(persisted, {
          deploy: "succeeds",
          destroyMisses: new Set(),
        });

        yield* Ref.set(faults, new Map([["/storage/kv/namespaces", { status: 403, body: "{}" }]]));

        const refused = yield* Effect.flip(start);
        const settled = yield* settle;

        expect(refused).toStrictEqual(
          Inventory.InventoryFailed.make({ operation: "list KV namespaces", status: 403, phase: "status" }),
        );
        expect(settled).toBe("not started");
        const observedCounts = yield* counts;

        expect(observedCounts).toStrictEqual({ deploys: 0, destroys: 0 });
        const observedState = yield* Ref.get(state);

        expect(observedState).toStrictEqual(persisted.account);
      }),
    );

    for (const { operation, served, persistedOwned, collision, repeatedItem } of hiddenOnUnreadPage) {
      const duplicatePage = servedPage({
        success: true,
        messages: [SyntheticCloudflare.bodyCanary],
        result: [repeatedItem, repeatedItem],
        result_info: { page: 1, per_page: 2, count: 2, total_count: 2 },
      });

      for (const { name, page } of [
        { name: "advertises an unread page", page: advertisesSecondPage },
        { name: "duplicates an unrelated ID to satisfy its total", page: duplicatePage },
      ]) {
        withPath.effect(`refuses when ${operation} ${name} and neither deploys nor destroys`, () =>
          Effect.gen(function* () {
            const persisted = { account: merge(unrelated, persistedOwned), databases: [] };

            const { state, faults, start, settle, counts } = yield* syntheticFixture(persisted, {
              deploy: "succeeds",
              destroyMisses: new Set(),
            });

            const fault = yield* page;

            yield* Ref.set(faults, new Map([[served, fault]]));

            const refused = yield* Effect.flip(start);
            const settled = yield* settle;
            const serialized = yield* encodeJson(refused);

            expect(refused).toStrictEqual(
              Inventory.InventoryFailed.make({ operation, status: 200, phase: "pagination" }),
            );
            expect(serialized).not.toContain(SyntheticCloudflare.bodyCanary);
            expect(serialized).not.toContain(SyntheticCloudflare.tokenCanary);
            expect(settled).toBe("not started");

            yield* Ref.set(faults, new Map());

            const honest = yield* Effect.flip(start);
            const settledAgain = yield* settle;

            expect(honest).toStrictEqual(collision);
            expect(settledAgain).toBe("not started");
            const observedCounts = yield* counts;

            expect(observedCounts).toStrictEqual({ deploys: 0, destroys: 0 });
            const observedState = yield* Ref.get(state);

            expect(observedState).toStrictEqual(persisted.account);
          }),
        );
      }
    }

    withPath.effect("destroys from Alchemy state when its own deploy fails before returning outputs", () =>
      Effect.gen(function* () {
        const { state, start, settle, counts } = yield* syntheticFixture(
          { account: unrelated, databases: [] },
          { deploy: "fails", destroyMisses: new Set() },
        );

        const started = yield* Effect.flip(start);
        const settled = yield* Effect.exit(settle);

        expect(started).toStrictEqual(DeployFailed.make({ step: "grants" }));
        assert(Exit.isFailure(settled));
        const torn = Cause.squash(settled.cause);

        expect(Predicate.isTagged(torn, "GrantsProbe.TeardownFailed")).toBe(true);
        expect(torn).toMatchObject({
          failures: [
            { step: "setup", failure: Teardown.Unclassified.make({ kind: "Fail", tag: "Synthetic.DeployFailed" }) },
          ],
        });
        const observedCounts = yield* counts;

        expect(observedCounts).toStrictEqual({ deploys: 1, destroys: 1 });
        const observedState = yield* Ref.get(state);

        expect(observedState).toStrictEqual(unrelated);
      }),
    );

    withPath.effect("fails cleanup evidence for a namespace no output named, after destroying the rest", () =>
      Effect.gen(function* () {
        const { state, start, settle, counts } = yield* syntheticFixture(
          { account: unrelated, databases: [] },
          { deploy: "succeeds", destroyMisses: new Set(["kv-fixture"]) },
        );

        yield* start;

        const settled = yield* Effect.flip(settle);
        const left = yield* Ref.get(state);

        expect(settled).toStrictEqual(Lifecycle.FixtureRemains.make({ resources: ["kv-fixture"] }));
        const observedCounts = yield* counts;

        expect(observedCounts).toStrictEqual({ deploys: 1, destroys: 1 });
        expect(Array.map(left.namespaces, (namespace) => namespace.id)).toStrictEqual([
          "kv-demos",
          "kv-a",
          "kv-b",
          "kv-fixture",
        ]);
        expect(left.scripts).toStrictEqual(unrelated.scripts);
      }),
    );

    withPath.effect("fails cleanup evidence when the final inventory cannot be read, after destroying", () =>
      Effect.gen(function* () {
        const { faults, start, settle, counts } = yield* syntheticFixture(
          { account: unrelated, databases: [] },
          { deploy: "succeeds", destroyMisses: new Set() },
        );

        yield* start;
        yield* Ref.set(faults, new Map([["/hyperdrive/configs", { status: 500, body: "{}" }]]));

        const settled = yield* Effect.flip(settle);

        expect(settled).toStrictEqual(
          Inventory.InventoryFailed.make({ operation: "list Hyperdrive configs", status: 500, phase: "status" }),
        );
        const observedCounts = yield* counts;

        expect(observedCounts).toStrictEqual({ deploys: 1, destroys: 1 });
      }),
    );

    withPath.effect("derives one run ID from the clock at setup and keeps it", () =>
      Effect.gen(function* () {
        const { start } = yield* syntheticFixture(
          { account: unrelated, databases: [] },
          { deploy: "succeeds", destroyMisses: new Set() },
        );

        yield* TestClock.setTime(1_767_225_600_000);

        const started = yield* start;

        yield* TestClock.adjust("1 hour");

        expect(started.runId).toBe("mjuohs00");
        expect(started.deployed).toStrictEqual(target);
      }),
    );
  });
});
