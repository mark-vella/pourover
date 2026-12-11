import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { Credentials } from "@distilled.cloud/planetscale/Credentials";
import { assert, describe, expect, it } from "@effect/vitest";

import type { BranchTarget } from "../../auth-grants-probe/Roles.ts";
import * as Teardown from "../../auth-grants-probe/Teardown.ts";
import * as Inventory from "../../auth-hyperdrive-rotation/Inventory.ts";
import * as Lifecycle from "../../auth-hyperdrive-rotation/Lifecycle.ts";
import * as Ownership from "../../auth-restricted-serving/Ownership.ts";
import * as FixtureDatabases from "../../fixtureDatabases.ts";
import * as SyntheticCloudflare from "../auth-hyperdrive-rotation/SyntheticCloudflare.ts";

class DeployFailed extends Schema.TaggedError<DeployFailed, { readonly brand: unique symbol }>()(
  "Synthetic.DeployFailed",
  { step: Schema.String },
) {}

class DestroyFailed extends Schema.TaggedError<DestroyFailed, { readonly brand: unique symbol }>()(
  "Synthetic.DestroyFailed",
  { step: Schema.String },
) {}

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const target: BranchTarget = {
  organization: "synthetic-org",
  database: "pvserving-db-g2serve",
  branch: "main",
};

const workers = {
  app: "pvserving-wwwapp-g2serve",
  api: "pvserving-apiworker-g2serve",
  auth: "pvserving-authworker-g2serve",
  onboarding: "pvserving-onboardingworker-g2serve",
  probe: "pvserving-servingprobe-g2serve",
};

const fixtureResources: SyntheticCloudflare.Account = {
  scripts: Record.values(workers),
  hyperdrives: [{ id: "hd-serving", name: "pvserving-authhyperdrive-g2serve", user: "pscale_api_r" }],
  namespaces: [{ id: "kv-serving", title: "pvserving-mailrecords-g2serve" }],
};

const rotationFixture: SyntheticCloudflare.Account = {
  scripts: ["pvrotation-auth-g2rot"],
  hyperdrives: [{ id: "hd-rotation", name: "pvrotation-authhyperdrive-g2rot", user: "pscale_api_a" }],
  namespaces: [{ id: "kv-rotation", title: "pvrotation-mailrecords-g2rot" }],
};

const merge = (left: SyntheticCloudflare.Account, right: SyntheticCloudflare.Account): SyntheticCloudflare.Account => ({
  scripts: [...left.scripts, ...right.scripts],
  hyperdrives: [...left.hyperdrives, ...right.hyperdrives],
  namespaces: [...left.namespaces, ...right.namespaces],
});

const without = (input: {
  readonly account: SyntheticCloudflare.Account;
  readonly gone: SyntheticCloudflare.Account;
  readonly misses: ReadonlySet<string>;
}): SyntheticCloudflare.Account => ({
  scripts: Array.filter(input.account.scripts, (name) => !input.gone.scripts.includes(name) || input.misses.has(name)),
  hyperdrives: Array.filter(
    input.account.hyperdrives,
    (hyperdrive) =>
      !Array.some(input.gone.hyperdrives, (h) => h.id === hyperdrive.id) || input.misses.has(hyperdrive.id),
  ),
  namespaces: Array.filter(
    input.account.namespaces,
    (namespace) => !Array.some(input.gone.namespaces, (n) => n.id === namespace.id) || input.misses.has(namespace.id),
  ),
});

const others = merge(SyntheticCloudflare.unrelated, rotationFixture);

const planetscaleBase = "https://planetscale.example/v1";

const databaseItem = (name: string) => ({
  id: `db-${name}`,
  url: `${planetscaleBase}/organizations/${target.organization}/databases/${name}`,
  branches_url: `${planetscaleBase}/organizations/${target.organization}/databases/${name}/branches`,
  ready: true,
  region: {
    id: "region-eu-central",
    provider: "AWS",
    enabled: true,
    public_ip_addresses: [],
    display_name: "AWS eu-central-1",
    location: "Frankfurt",
    slug: "eu-central",
    current_default: false,
    mysql_supported: true,
    postgresql_supported: true,
    neki_supported: false,
  },
  html_url: `https://planetscale.example/${target.organization}/${name}`,
  name,
  state: "ready",
  created_at: "2026-11-02T00:00:00.000Z",
  updated_at: "2026-11-02T00:00:00.000Z",
  kind: "postgresql",
});

const pageLink = (page: number | null) =>
  page === null ? null : `${planetscaleBase}/organizations/${target.organization}/databases?page=${page}`;

const listing = (names: ReadonlyArray<string>, url: URL) => {
  const query = url.searchParams.get("q") ?? "";
  const page = Number(url.searchParams.get("page") ?? "1");
  const perPage = Number(url.searchParams.get("per_page") ?? "25");
  const matching = Array.filter(names, (name) => Function.pipe(name, String.includes(query)));
  const totalPages = Math.ceil(matching.length / perPage);
  const next = page < totalPages ? page + 1 : null;
  const previous = page > 1 ? page - 1 : null;

  return {
    type: "list",
    current_page: page,
    per_page: perPage,
    next_page: next,
    next_page_url: pageLink(next),
    prev_page: previous,
    prev_page_url: pageLink(previous),
    total_count: matching.length,
    total_pages: totalPages,
    data: Array.map(matching.slice((page - 1) * perPage, page * perPage), databaseItem),
  };
};

type Listing = ReturnType<typeof listing>;

type Distort = (honest: Listing) => Listing;

const withSyntheticPlanetscale =
  (input: {
    readonly databases: Ref.Ref<ReadonlyArray<string>>;
    readonly distort: Ref.Ref<Option.Option<Distort>>;
    readonly requests: Ref.Ref<ReadonlyArray<string>>;
  }) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(
        Credentials,
        Effect.succeed({
          type: "oauth" as const,
          accessToken: Redacted.make(SyntheticCloudflare.tokenCanary),
          organization: target.organization,
          apiBaseUrl: planetscaleBase,
        }),
      ),
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.make((request, url) =>
          Effect.gen(function* () {
            const names = yield* Ref.get(input.databases);
            const maybeFault = yield* Ref.get(input.distort);
            const honest = listing(names, url);
            const served = Option.match(maybeFault, { onNone: () => honest, onSome: (apply) => apply(honest) });

            yield* Ref.update(input.requests, (all) => [...all, `${url.pathname}${url.search}`]);

            // The fake encodes only listings it builds itself, so a failed encode is a defect of the fake.
            const body = yield* encodeJson(served).pipe(Effect.orDie);

            return HttpClientResponse.fromWeb(request, new Response(body, { status: 200 }));
          }),
        ),
      ),
    );

const observations = FileSystem.makeNoop({ makeDirectory: () => Effect.void, writeFileString: () => Effect.void });

type Options = {
  readonly deploy: "succeeds" | "fails before outputs" | "fails before the database";
  readonly destroy: "succeeds" | "fails";
  readonly destroyMisses: ReadonlySet<string>;
};

const outputs = { target, workers, hyperdrive: { id: "hd-serving" } };

const syntheticAccount = Effect.fnUntraced(function* (
  persisted: { readonly account: SyntheticCloudflare.Account; readonly databases: ReadonlyArray<string> },
  options: Options,
  stageState: ReadonlyArray<string> = [],
) {
  const state = yield* Ref.make(persisted.account);
  const databases = yield* Ref.make(persisted.databases);
  const faults = yield* Ref.make<ReadonlyMap<string, SyntheticCloudflare.Fault>>(new Map());
  const listingFault = yield* Ref.make(Option.none<Distort>());
  const requests = yield* Ref.make<ReadonlyArray<string>>([]);
  const calls = yield* Ref.make<ReadonlyArray<string>>([]);
  const call = (name: string) => Ref.update(calls, (all) => [...all, name]);

  const ownership = Ownership.servingOwnership({
    stageResources: call("stage state").pipe(Effect.as(stageState)),
    organization: call("organization").pipe(Effect.as(target.organization)),
    fixtureDatabases: (organization) =>
      call(`list ${organization}`).pipe(
        Effect.andThen(FixtureDatabases.fixtureDatabases(organization, Ownership.physicalPrefix)),
        withSyntheticPlanetscale({ databases, distort: listingFault, requests }),
      ),
    cloudflare: (effect) => Function.pipe(effect, SyntheticCloudflare.withSyntheticCloudflare(state, faults)),
    deploy: Effect.gen(function* () {
      yield* call("deploy");

      if (options.deploy === "fails before the database") {
        return yield* DeployFailed.make({ step: "database" });
      }

      yield* Ref.update(databases, (names) => [...names, target.database]);
      yield* Ref.update(state, (account) => merge(account, fixtureResources));

      if (options.deploy === "fails before outputs") {
        return yield* DeployFailed.make({ step: "website" });
      }

      return outputs;
    }),
    destroy: Effect.gen(function* () {
      yield* call("destroy");

      if (options.destroy === "fails") {
        return yield* DestroyFailed.make({ step: "auth worker" });
      }

      yield* Ref.update(databases, (names) =>
        Array.filter(names, (name) => name !== target.database || options.destroyMisses.has(name)),
      );

      return yield* Ref.update(state, (account) =>
        without({ account, gone: fixtureResources, misses: options.destroyMisses }),
      );
    }),
    awaitDatabaseAbsence: (seen) => call(`await absence ${seen.database}`).pipe(Effect.as("NotFound" as const)),
  });

  const provided = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
    effect.pipe(Effect.provideService(FileSystem.FileSystem, observations));

  return {
    state,
    databases,
    faults,
    listingFault,
    requests: Ref.get(requests),
    calls: Ref.get(calls),
    start: provided(ownership.start),
    settle: provided(ownership.settle),
  };
});

const succeeding: Options = { deploy: "succeeds", destroy: "succeeds", destroyMisses: new Set() };

describe("restricted serving fixture ownership", () => {
  it.layer(Path.layer)((withPath) => {
    withPath.effect("deploys into an empty prefix, destroys what it deployed and leaves other fixtures alone", () =>
      Effect.gen(function* () {
        const account = yield* syntheticAccount({ account: others, databases: ["pvrotation-db"] }, succeeding);

        const started = yield* account.start;
        const settled = yield* account.settle;
        const left = yield* Ref.get(account.state);
        const calls = yield* account.calls;

        expect(started.deployed).toStrictEqual(outputs);
        expect(settled).toBe("settled");
        expect(left).toStrictEqual(others);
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

    for (const [name, persisted, collision] of [
      [
        "a persisted Worker",
        { account: merge(others, { scripts: [workers.auth], hyperdrives: [], namespaces: [] }), databases: [] },
        Lifecycle.FixtureCollision.make({ databases: [], scripts: [workers.auth], hyperdrives: [], namespaces: [] }),
      ],
      [
        "a persisted database",
        { account: others, databases: [target.database] },
        Lifecycle.FixtureCollision.make({
          databases: [target.database],
          scripts: [],
          hyperdrives: [],
          namespaces: [],
        }),
      ],
    ] as const) {
      withPath.effect(`refuses ${name} and neither deploys nor destroys`, () =>
        Effect.gen(function* () {
          const account = yield* syntheticAccount(persisted, succeeding);

          const refused = yield* Effect.flip(account.start);
          const settled = yield* account.settle;
          const left = yield* Ref.get(account.state);
          const databases = yield* Ref.get(account.databases);
          const calls = yield* account.calls;

          expect(refused).toStrictEqual(collision);
          expect(settled).toBe("not started");
          expect(left).toStrictEqual(persisted.account);
          expect(databases).toStrictEqual(persisted.databases);
          expect(calls).toStrictEqual(["stage state", "organization", "list synthetic-org"]);
        }),
      );
    }

    withPath.effect("refuses a stage whose Alchemy state is not empty before reading or changing anything else", () =>
      Effect.gen(function* () {
        const account = yield* syntheticAccount({ account: others, databases: [] }, succeeding, ["ServingDatabase"]);

        const refused = yield* Effect.flip(account.start);
        const settled = yield* account.settle;
        const left = yield* Ref.get(account.state);
        const calls = yield* account.calls;

        expect(refused).toStrictEqual(Ownership.StageOccupied.make({ resources: ["ServingDatabase"] }));
        expect(settled).toBe("not started");
        expect(left).toStrictEqual(others);
        expect(calls).toStrictEqual(["stage state"]);
      }),
    );

    withPath.effect("refuses after an unreadable baseline and neither deploys nor destroys", () =>
      Effect.gen(function* () {
        const account = yield* syntheticAccount({ account: others, databases: [] }, succeeding);
        const body = yield* encodeJson({ secret: SyntheticCloudflare.bodyCanary });

        yield* Ref.set(account.faults, new Map([["/workers/scripts", { status: 502, body }]]));

        const refused = yield* Effect.flip(account.start);
        const settled = yield* account.settle;
        const calls = yield* account.calls;
        const serialized = yield* encodeJson(refused);

        expect(refused).toStrictEqual(
          Inventory.InventoryFailed.make({ operation: "list Workers scripts", status: 502, phase: "status" }),
        );
        expect(serialized).not.toContain(SyntheticCloudflare.bodyCanary);
        expect(serialized).not.toContain(SyntheticCloudflare.tokenCanary);
        expect(settled).toBe("not started");
        expect(calls).toStrictEqual(["stage state", "organization", "list synthetic-org"]);
      }),
    );

    withPath.effect("destroys a deploy that returned no outputs, through the database it created", () =>
      Effect.gen(function* () {
        const account = yield* syntheticAccount(
          { account: others, databases: [] },
          { ...succeeding, deploy: "fails before outputs" },
        );

        const started = yield* Effect.flip(account.start);
        const settled = yield* account.settle;
        const left = yield* Ref.get(account.state);
        const databases = yield* Ref.get(account.databases);
        const calls = yield* account.calls;

        expect(started).toStrictEqual(DeployFailed.make({ step: "website" }));
        expect(settled).toBe("settled");
        expect(left).toStrictEqual(others);
        expect(databases).toStrictEqual([]);
        expect(calls).toContain("destroy");
        expect(calls).toContain(`await absence ${target.database}`);
      }),
    );

    withPath.effect("destroys from Alchemy state when the deploy failed before any database, and says so", () =>
      Effect.gen(function* () {
        const account = yield* syntheticAccount(
          { account: others, databases: [] },
          { ...succeeding, deploy: "fails before the database" },
        );

        const started = yield* Effect.flip(account.start);
        const settled = yield* Effect.exit(account.settle);
        const calls = yield* account.calls;

        expect(started).toStrictEqual(DeployFailed.make({ step: "database" }));
        assert(Exit.isFailure(settled));
        expect(Cause.squash(settled.cause)).toStrictEqual(
          Teardown.ProbeTeardownFailed.make({
            failures: [
              { step: "setup", failure: Teardown.Unclassified.make({ kind: "Fail", tag: "Synthetic.DeployFailed" }) },
            ],
          }),
        );
        expect(calls).toContain("destroy");
        expect(Array.some(calls, (name) => Function.pipe(name, String.startsWith("await absence")))).toBe(false);
      }),
    );

    withPath.effect("keeps the destroy failure and what remains after a failed deploy", () =>
      Effect.gen(function* () {
        const account = yield* syntheticAccount(
          { account: others, databases: [] },
          { deploy: "fails before outputs", destroy: "fails", destroyMisses: new Set() },
        );

        const started = yield* Effect.flip(account.start);
        const settled = yield* Effect.exit(account.settle);

        expect(started).toStrictEqual(DeployFailed.make({ step: "website" }));
        assert(Exit.isFailure(settled));

        const errors = Function.pipe(
          settled.cause.reasons,
          Array.filter(Cause.isFailReason),
          Array.map((reason) => reason.error),
        );

        expect(errors).toStrictEqual([
          Teardown.ProbeTeardownFailed.make({
            failures: [
              {
                step: "destroy fixture",
                failure: Teardown.Unclassified.make({ kind: "Fail", tag: "Synthetic.DestroyFailed" }),
              },
            ],
          }),
          Lifecycle.FixtureRemains.make({
            resources: [
              `database ${target.database}`,
              ...Array.map(fixtureResources.scripts, (name) => `cloudflare ${name}`),
              "cloudflare hd-serving",
              "cloudflare kv-serving",
            ],
          }),
        ]);
      }),
    );

    withPath.effect("does not accept an unexpected status as absence of a target it saw", () =>
      Effect.gen(function* () {
        const account = yield* syntheticAccount({ account: others, databases: [] }, succeeding);

        yield* account.start;
        yield* Ref.set(
          account.faults,
          new Map([
            [`/workers/scripts/${workers.probe}/settings`, { status: 500, body: SyntheticCloudflare.bodyCanary }],
          ]),
        );

        const settled = yield* Effect.flip(account.settle);
        const serialized = yield* encodeJson(settled);

        expect(settled).toStrictEqual(
          Inventory.InventoryFailed.make({ operation: "get Worker script", status: 500, phase: "status" }),
        );
        expect(serialized).not.toContain(SyntheticCloudflare.bodyCanary);
      }),
    );

    withPath.effect("fails when a target it saw is still present after the destroy", () =>
      Effect.gen(function* () {
        const account = yield* syntheticAccount(
          { account: others, databases: [] },
          { ...succeeding, destroyMisses: new Set([workers.auth]) },
        );

        yield* account.start;

        const settled = yield* Effect.flip(account.settle);

        expect(settled).toStrictEqual(Lifecycle.FixtureRemains.make({ resources: [`cloudflare ${workers.auth}`] }));
      }),
    );
  });
});

const legacy = "legacy-pvserving-archive";

const incomplete = Inventory.InventoryFailed.make({
  operation: "list PlanetScale databases",
  status: 200,
  phase: "pagination",
});

const hidden = { account: others, databases: [target.database, legacy, "pvrotation-db"] };

const emptied = (honest: Listing): Listing => ({ ...honest, data: [], total_count: 0, total_pages: 0 });

const distortions: ReadonlyArray<readonly [string, Distort]> = [
  ["an empty page that still counts its databases", (honest) => ({ ...honest, data: [] })],
  [
    "a page numbered 2",
    (honest) => ({ ...emptied(honest), current_page: 2, prev_page: 1, prev_page_url: pageLink(1) }),
  ],
  ["a first page that links a previous page", (honest) => ({ ...emptied(honest), prev_page_url: pageLink(1) })],
  ["a page that links a next page by URL only", (honest) => ({ ...emptied(honest), next_page_url: pageLink(2) })],
  ["a page that names a next page", (honest) => ({ ...emptied(honest), next_page: 2, next_page_url: pageLink(2) })],
  ["an empty page that counts two pages", (honest) => ({ ...emptied(honest), total_pages: 2 })],
  ["a page smaller than the data it holds", (honest) => ({ ...honest, per_page: 1 })],
  ["a fractional page size", (honest) => ({ ...emptied(honest), per_page: 0.5 })],
  ["a response that is not a list", (honest) => ({ ...emptied(honest), type: "database" })],
  [
    "two databases with one name",
    (honest) => ({
      ...honest,
      data: [databaseItem(target.database), { ...databaseItem(target.database), id: "db-2" }],
    }),
  ],
  [
    "two databases with one id",
    (honest) => ({
      ...honest,
      data: [databaseItem(target.database), { ...databaseItem(legacy), id: `db-${target.database}` }],
    }),
  ],
];

describe("restricted serving fixture ownership over the PlanetScale listing", () => {
  it.layer(Path.layer)((withPath) => {
    for (const [name, distort] of distortions) {
      withPath.effect(
        `refuses ${name} before deploying, then finds the hidden database once the listing is whole`,
        () =>
          Effect.gen(function* () {
            const account = yield* syntheticAccount(hidden, succeeding);

            yield* Ref.set(account.listingFault, Option.some(distort));

            const refused = yield* Effect.flip(account.start);
            const settled = yield* account.settle;

            yield* Ref.set(account.listingFault, Option.none());

            const collided = yield* Effect.flip(account.start);
            const left = yield* Ref.get(account.state);
            const databases = yield* Ref.get(account.databases);
            const calls = yield* account.calls;

            expect(refused).toStrictEqual(incomplete);
            expect(settled).toBe("not started");
            expect(collided).toStrictEqual(
              Lifecycle.FixtureCollision.make({
                databases: [target.database],
                scripts: [],
                hyperdrives: [],
                namespaces: [],
              }),
            );
            expect(left).toStrictEqual(hidden.account);
            expect(databases).toStrictEqual(hidden.databases);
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
    }

    withPath.effect("asks for the first page of databases named with the prefix, a hundred at a time", () =>
      Effect.gen(function* () {
        const account = yield* syntheticAccount(hidden, succeeding);

        yield* Effect.flip(account.start);

        const requests = yield* account.requests;
        const [request] = requests;

        assert(request !== undefined && requests.length === 1);
        const url = new URL(request, planetscaleBase);

        expect(url.pathname).toBe(`/v1/organizations/${target.organization}/databases`);
        expect(url.searchParams.get("q")).toBe("pvserving");
        expect(url.searchParams.get("page")).toBe("1");
        expect(url.searchParams.get("per_page")).toBe("100");
      }),
    );

    for (const [name, totalPages] of [
      ["no pages", 0],
      ["one empty page", 1],
    ] as const) {
      withPath.effect(
        `deploys over a complete listing that counts ${name} and a name that only contains the prefix`,
        () =>
          Effect.gen(function* () {
            const account = yield* syntheticAccount({ account: others, databases: [legacy] }, succeeding);

            yield* Ref.set(
              account.listingFault,
              Option.some((honest: Listing) => ({
                ...honest,
                data: Array.filter(honest.data, (item) => item.name !== legacy),
                total_count: 0,
                total_pages: totalPages,
              })),
            );

            const started = yield* account.start;

            yield* Ref.set(account.listingFault, Option.none());

            const settled = yield* account.settle;
            const databases = yield* Ref.get(account.databases);

            expect(started.deployed).toStrictEqual(outputs);
            expect(settled).toBe("settled");
            expect(databases).toStrictEqual([legacy]);
          }),
      );
    }

    withPath.effect("deploys over a complete single page whose only match does not start with the prefix", () =>
      Effect.gen(function* () {
        const account = yield* syntheticAccount({ account: others, databases: [legacy] }, succeeding);

        const started = yield* account.start;
        const settled = yield* account.settle;
        const databases = yield* Ref.get(account.databases);

        expect(started.baseline.databases).toStrictEqual([]);
        expect(settled).toBe("settled");
        expect(databases).toStrictEqual([legacy]);
      }),
    );

    withPath.effect("does not read a contradictory final listing as the absence of a database the destroy left", () =>
      Effect.gen(function* () {
        const account = yield* syntheticAccount(
          { account: others, databases: [] },
          { ...succeeding, destroyMisses: new Set([target.database]) },
        );

        yield* account.start;
        yield* Ref.set(
          account.listingFault,
          Option.some((honest: Listing) => ({ ...honest, data: [] })),
        );

        const uncertain = yield* Effect.flip(account.settle);

        yield* Ref.set(account.listingFault, Option.none());

        const remaining = yield* Effect.flip(account.settle);
        const calls = yield* account.calls;

        expect(uncertain).toStrictEqual(incomplete);
        expect(remaining).toStrictEqual(Lifecycle.FixtureRemains.make({ resources: [`database ${target.database}`] }));
        expect(Array.filter(calls, (name) => name === "destroy")).toStrictEqual(["destroy", "destroy"]);
      }),
    );
  });
});

describe("complete PlanetScale inventory", () => {
  for (const prefix of ["pvruntimegrants-grantsdatabase", "pvrotation", "pvserving"]) {
    it.effect(`keeps ${prefix} isolated and refuses contradictory completeness`, () =>
      Effect.gen(function* () {
        const names = [`${prefix}-owned`, `legacy-${prefix}-archive`, "unrelated-database"];
        const databases = yield* Ref.make<ReadonlyArray<string>>(names);
        const fault = yield* Ref.make(Option.none<Distort>());
        const requests = yield* Ref.make<ReadonlyArray<string>>([]);
        const provided = withSyntheticPlanetscale({ databases, distort: fault, requests });

        const complete = yield* FixtureDatabases.fixtureDatabases(target.organization, prefix).pipe(provided);

        expect(complete).toStrictEqual([`${prefix}-owned`]);

        yield* Ref.set(
          fault,
          Option.some((honest: Listing) => ({ ...honest, data: [] })),
        );

        const refused = yield* Effect.flip(
          FixtureDatabases.fixtureDatabases(target.organization, prefix).pipe(provided),
        );

        expect(refused).toStrictEqual(
          Inventory.InventoryFailed.make({
            operation: "list PlanetScale databases",
            status: 200,
            phase: "pagination",
          }),
        );

        yield* Ref.set(fault, Option.none());

        const recovered = yield* FixtureDatabases.fixtureDatabases(target.organization, prefix).pipe(provided);
        const observed = yield* Ref.get(requests);

        expect(recovered).toStrictEqual([`${prefix}-owned`]);
        expect(observed).toStrictEqual([
          `/v1/organizations/synthetic-org/databases?q=${prefix}&page=1&per_page=100`,
          `/v1/organizations/synthetic-org/databases?q=${prefix}&page=1&per_page=100`,
          `/v1/organizations/synthetic-org/databases?q=${prefix}&page=1&per_page=100`,
        ]);
      }),
    );
  }
});
