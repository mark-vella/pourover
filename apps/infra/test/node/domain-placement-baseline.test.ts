import { InMemoryService, State } from "alchemy/State";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as Tracer from "effect/Tracer";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { assert, describe, expect, it } from "@effect/vitest";

import * as Inventory from "../domain-placement/Inventory.ts";
import * as Lifecycle from "../domain-placement/Lifecycle.ts";
import * as RetainedCanaries from "./retainedCanaries.ts";

const STACK = "PvPlacement";

const STAGE = "euprobe";

const TOKEN = "e2-bearer-canary-5f1c";

const OPAQUE = "e2-opaque-canary-9b2d";

type Namespace = { readonly id: string; readonly name: string; readonly script: string | null };

const OWNED: Namespace = { id: "owned-namespace", name: "pvplacement-e2placement_CounterAggregate", script: null };

const UNRELATED: ReadonlyArray<Namespace> = [
  { id: "ns-a", name: "pourover-gateway-dev_Session", script: "pourover-gateway-dev" },
  { id: "ns-b", name: "acme-api_Room", script: "acme-api" },
  { id: "ns-c", name: "globex-app_Flow", script: "globex-app" },
  { id: "ns-d", name: "demos_Bucket", script: null },
  { id: "ns-e", name: "other_Account", script: "other" },
];

type NamespaceListing = (page: number, all: ReadonlyArray<Namespace>) => Schema.Json;

type Page = {
  readonly success: true;
  readonly result: ReadonlyArray<Namespace>;
  readonly result_info: Readonly<Record<string, number>>;
};

const pageOf = (perPage: number, totals: boolean, page: number, all: ReadonlyArray<Namespace>): Page => {
  const result = all.slice((page - 1) * perPage, page * perPage);
  const info = { page, per_page: perPage, count: result.length };

  return {
    success: true,
    result,
    result_info: totals ? { ...info, total_count: all.length, total_pages: Math.ceil(all.length / perPage) } : info,
  };
};

const valid =
  (perPage: number, totals: boolean): NamespaceListing =>
  (page, all) =>
    pageOf(perPage, totals, page, all);

const pageTotalsOnly =
  (perPage: number): NamespaceListing =>
  (page, all) => {
    const body = pageOf(perPage, false, page, all);

    return {
      ...body,
      result_info: { ...body.result_info, total_pages: Math.ceil(all.length / perPage) },
    };
  };

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const json = (request: HttpClientRequest.HttpClientRequest, body: Schema.Json, status = 200) =>
  encodeJson(body).pipe(
    Effect.orDie,
    Effect.map((text) => HttpClientResponse.fromWeb(request, new Response(text, { status }))),
  );

type ScriptListing = (names: ReadonlyArray<string>) => Schema.Json;

const listedScripts = (names: ReadonlyArray<string>) => ({ success: true, result: Array.map(names, (id) => ({ id })) });

const fakeCloud = Effect.fnUntraced(function* (
  listing: NamespaceListing,
  scriptListing: ScriptListing = listedScripts,
) {
  const scripts = yield* Ref.make<ReadonlyArray<string>>(["pourover-gateway-dev", "acme-api", "globex-app"]);
  const namespaces = yield* Ref.make<ReadonlyArray<Namespace>>(UNRELATED);
  const calls = yield* Ref.make<ReadonlyArray<string>>([]);
  const call = (name: string) => Ref.update(calls, (all) => [...all, name]);

  const client = HttpClient.make((request) =>
    Effect.gen(function* () {
      const url = new URL(request.url);

      if (request.method !== "GET") {
        yield* call(`refused ${request.method}`);

        return yield* json(request, { success: false }, 405);
      }

      if (Function.pipe(url.pathname, String.endsWith("/workers/scripts"))) {
        const names = yield* Ref.get(scripts);

        return yield* json(request, scriptListing(names));
      }

      if (Function.pipe(url.pathname, String.endsWith("/workers/durable_objects/namespaces"))) {
        const all = yield* Ref.get(namespaces);

        return yield* json(request, listing(Number(url.searchParams.get("page")), all));
      }

      return yield* json(request, { success: false }, 404);
    }),
  );

  const read = Effect.map(Inventory.readInventory(STACK, STAGE), (result) => result.inventory);

  return {
    scripts,
    namespaces,
    calls,
    client,
    run: Lifecycle.runOwned({
      baseline: Lifecycle.requireAbsent(read, ""),
      started: call("started"),
      work: call("deploy").pipe(
        Effect.andThen(Ref.update(scripts, (all) => [...all, "pvplacement-e2placement"])),
        Effect.andThen(Ref.update(namespaces, (all) => [...all, OWNED])),
      ),
      destroy: call("destroy").pipe(
        Effect.andThen(
          Ref.update(scripts, (all) =>
            Array.filter(all, (name) => !Function.pipe(name, String.startsWith("pvplacement"))),
          ),
        ),
        Effect.andThen(Ref.update(namespaces, (all) => Array.filter(all, (namespace) => namespace.id !== OWNED.id))),
      ),
      verify: Lifecycle.requireAbsent(read, ""),
      evidence: () => call("evidence"),
      budget: Duration.minutes(5),
    }),
  };
});

const withCredentials =
  (token: Effect.Effect<Redacted.Redacted>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(
        Cloudflare.Credentials,
        Effect.map(token, (apiToken) => ({
          type: "apiToken" as const,
          apiBaseUrl: "https://synthetic.example/client/v4",
          apiToken,
        })),
      ),
      Effect.provideService(
        Cloudflare.CloudflareEnvironment,
        Effect.succeed({
          type: "apiToken" as const,
          apiToken: Redacted.make("synthetic-environment"),
          accountId: "synthetic-account",
          source: { type: "env" as const },
        }),
      ),
    );

const withCloud =
  (client: HttpClient.HttpClient) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      withCredentials(Effect.succeed(Redacted.make(TOKEN))),
      Effect.provideService(HttpClient.HttpClient, client),
      Effect.provideService(State, InMemoryService({ Pourover: { prod: {} } })),
    );

const ownedRun = Effect.fnUntraced(function* (listing: NamespaceListing, scriptListing?: ScriptListing) {
  const cloud = yield* fakeCloud(listing, scriptListing);

  const { exit, stages } = yield* Effect.gen(function* () {
    const ran = yield* Effect.exit(cloud.run);
    const resolveState = yield* State;
    const state = yield* resolveState;
    const listed = yield* state.listStages("Pourover");

    return { exit: ran, stages: listed };
  }).pipe(withCloud(cloud.client));

  const calls = yield* Ref.get(cloud.calls);
  const namespaces = yield* Ref.get(cloud.namespaces);

  return { exit, calls, namespaces, stages };
});

const pagination = Inventory.InventoryFailed.make({
  route: "/workers/durable_objects/namespaces",
  reason: "pagination",
  status: 200,
});

const firstPageBody = Inventory.InventoryFailed.make({
  route: "/workers/durable_objects/namespaces?page=1&per_page=100",
  reason: "body",
  status: 200,
});

const badPages: ReadonlyArray<readonly [string, NamespaceListing, Inventory.InventoryFailed]> = [
  ["no result_info", () => ({ success: true, result: [] }), firstPageBody],
  ["null result_info", () => ({ success: true, result: [], result_info: null }), firstPageBody],
  [
    "zero and negative metadata",
    () => ({ success: true, result: [], result_info: { page: 0, per_page: 0, count: -1, total_pages: -1 } }),
    firstPageBody,
  ],
  [
    "a negative total",
    () => ({ success: true, result: [], result_info: { page: 1, per_page: 100, count: 0, total_count: -1 } }),
    firstPageBody,
  ],
  [
    "a count that disagrees with the result",
    (page, all) => ({ ...pageOf(100, true, page, all), result: [] }),
    pagination,
  ],
  [
    "a total the empty result contradicts",
    () => ({
      success: true,
      result: [],
      result_info: { page: 1, per_page: 100, count: 0, total_count: 1, total_pages: 1 },
    }),
    pagination,
  ],
  [
    "page counts that disagree with the total",
    (page, all) => {
      const body = pageOf(2, true, page, all);

      return { ...body, result_info: { ...body.result_info, total_pages: 2 } };
    },
    pagination,
  ],
  [
    "an empty opening page with an advertised later page but no count total",
    () => ({ success: true, result: [], result_info: { page: 1, per_page: 100, count: 0, total_pages: 2 } }),
    pagination,
  ],
  [
    "a terminal empty page contradicting the advertised page total",
    (page, all) => {
      const body = pageOf(2, false, page, all);
      const result = page === 3 ? [] : body.result;

      return { ...body, result, result_info: { ...body.result_info, count: result.length, total_pages: 3 } };
    },
    pagination,
  ],
  [
    "a short intermediate page with only a page total",
    (page, all) => {
      const body = pageOf(2, false, page, all);
      const result = page === 1 ? body.result.slice(0, 1) : body.result;

      return { ...body, result, result_info: { ...body.result_info, count: result.length, total_pages: 3 } };
    },
    pagination,
  ],
  [
    "a non-empty page advertising zero pages without a count total",
    (page, all) => {
      const body = pageOf(100, false, page, all);

      return { ...body, result_info: { ...body.result_info, total_pages: 0 } };
    },
    pagination,
  ],
  ["a repeated first page", (_page, all) => pageOf(2, true, 1, all), pagination],
  [
    "the same ids on a later page",
    (page, all) => {
      const body = pageOf(2, true, page, all);

      return page === 2 ? { ...body, result: all.slice(0, 2) } : body;
    },
    pagination,
  ],
  [
    "a later page that reports another page number",
    (page, all) => {
      const body = pageOf(2, true, page, all);

      return page === 2 ? { ...body, result_info: { ...body.result_info, page: 3 } } : body;
    },
    pagination,
  ],
  [
    "a count that disagrees with a non-empty result",
    (page, all) => {
      const body = pageOf(2, true, page, all);

      return page === 1 ? { ...body, result_info: { ...body.result_info, count: 3 } } : body;
    },
    pagination,
  ],
  [
    "more results than the page size",
    (page, all) => ({
      success: true,
      result: all,
      result_info: { page, per_page: 1, count: all.length, total_count: all.length, total_pages: all.length },
    }),
    pagination,
  ],
  [
    "totals that change between pages",
    (page, all) => {
      const body = pageOf(2, true, page, all);

      return page === 2 ? { ...body, result_info: { ...body.result_info, total_count: 6 } } : body;
    },
    pagination,
  ],
  [
    "pages that never end",
    (page, all) => ({
      success: true,
      result: [{ ...all[0], id: `ns-${page}` }],
      result_info: { page, per_page: 1, count: 1 },
    }),
    pagination,
  ],
];

describe("baseline inventory protocol", () => {
  for (const [label, listing, failure] of badPages) {
    it.effect(`${label} neither deploys nor destroys, and unrelated resources survive`, () =>
      Effect.gen(function* () {
        const { exit, calls, namespaces, stages } = yield* ownedRun(listing);

        assert(Exit.isFailure(exit));
        expect(Cause.squash(exit.cause)).toEqual(failure);
        expect(calls).toEqual([]);
        expect(namespaces).toEqual(UNRELATED);
        expect(stages).toEqual(["prod"]);
      }),
    );
  }

  for (const [label, scriptListing] of [
    [
      "a script list that advertises more scripts",
      (names) => ({ ...listedScripts(names), result_info: { count: names.length, total_count: names.length + 1 } }),
    ],
    [
      "a script list that advertises more pages",
      (names) => ({ ...listedScripts(names), result_info: { total_pages: 2 } }),
    ],
    ["a script list with a repeated script", (names) => listedScripts([...names, names[0] ?? "pourover"])],
  ] as const satisfies ReadonlyArray<readonly [string, ScriptListing]>) {
    it.effect(`${label} neither deploys nor destroys`, () =>
      Effect.gen(function* () {
        const { exit, calls, namespaces } = yield* ownedRun(valid(100, true), scriptListing);

        assert(Exit.isFailure(exit));
        expect(Cause.squash(exit.cause)).toEqual(
          Inventory.InventoryFailed.make({ route: "/workers/scripts", reason: "pagination", status: 200 }),
        );
        expect(calls).toEqual([]);
        expect(namespaces).toEqual(UNRELATED);
      }),
    );
  }

  it.effect("an owned namespace on a later page is a collision before anything starts", () =>
    Effect.gen(function* () {
      const { exit, calls } = yield* ownedRun((page, all) =>
        pageOf(2, true, page, [...all.slice(0, 4), OWNED, ...all.slice(4)]),
      );

      assert(Exit.isFailure(exit));
      expect(Cause.squash(exit.cause)).toEqual(Lifecycle.BaselineCollision.make({ owned: [`namespace:${OWNED.id}`] }));
      expect(calls).toEqual([]);
    }),
  );

  it.effect("an advertised unread page cannot hide a pre-existing owned namespace from admission", () =>
    Effect.gen(function* () {
      const initial = [...UNRELATED, OWNED];

      const cloud = yield* fakeCloud((page, all) => ({
        success: true,
        result: page === 1 ? [] : all,
        result_info: { page, per_page: 100, count: page === 1 ? 0 : all.length, total_pages: 2 },
      }));

      yield* Ref.set(cloud.namespaces, initial);

      const exit = yield* Effect.exit(cloud.run).pipe(withCloud(cloud.client));
      const calls = yield* Ref.get(cloud.calls);
      const namespaces = yield* Ref.get(cloud.namespaces);

      expect(calls).toEqual([]);
      expect(namespaces).toEqual(initial);
      assert(Exit.isFailure(exit));
      expect(Cause.squash(exit.cause)).toEqual(pagination);
    }),
  );

  for (const pages of [0, 1]) {
    it.effect(`an empty inventory advertising only ${pages} total pages remains valid absence`, () =>
      Effect.gen(function* () {
        const cloud = yield* fakeCloud((page) => ({
          success: true,
          result: [],
          result_info: { page, per_page: 100, count: 0, total_pages: pages },
        }));

        yield* Ref.set(cloud.namespaces, []);

        const exit = yield* Effect.exit(cloud.run).pipe(withCloud(cloud.client));
        const calls = yield* Ref.get(cloud.calls);
        const namespaces = yield* Ref.get(cloud.namespaces);

        expect(exit).toEqual(Exit.void);
        expect(calls).toEqual(["started", "deploy", "destroy", "evidence"]);
        expect(namespaces).toEqual([]);
      }),
    );
  }

  for (const [label, listing] of [
    ["several pages with only page totals", pageTotalsOnly(2)],
    ["several pages with totals", valid(2, true)],
    ["several pages ending on an empty page", valid(2, false)],
    ["one page with totals", valid(100, true)],
  ] as const) {
    it.effect(`${label} lets the owned run deploy, destroy and verify`, () =>
      Effect.gen(function* () {
        const { exit, calls, namespaces } = yield* ownedRun(listing);

        expect(exit).toEqual(Exit.void);
        expect(calls).toEqual(["started", "deploy", "destroy", "evidence"]);
        expect(namespaces).toEqual(UNRELATED);
      }),
    );
  }

  it.effect("a genuinely empty namespace list is absence", () =>
    Effect.gen(function* () {
      const cloud = yield* fakeCloud((page) => ({
        success: true,
        result: [],
        result_info: { page, per_page: 100, count: 0, total_count: 0, total_pages: 0 },
      }));

      const read = yield* Inventory.readInventory(STACK, STAGE).pipe(withCloud(cloud.client));

      expect(read.counts).toEqual({ scripts: 3, namespaces: 0 });
      expect(read.inventory).toEqual({ scripts: [], namespaces: [], stateResources: [] });
    }),
  );
});

type Server = Parameters<typeof HttpClient.make>[0];

const served: Server = (request) =>
  Function.pipe(new URL(request.url).pathname, String.endsWith("/workers/scripts"))
    ? json(request, { success: true, result: [{ id: OPAQUE }] })
    : json(request, pageOf(100, true, 1, []));

const refusing: Server = (request) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, new Response(OPAQUE, { status: 503 })));

const garbled: Server = (request) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, new Response(`{"opaque":"${OPAQUE}"`, { status: 200 })));

const broken: Server = (request) =>
  Effect.fail(
    new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({ request, cause: new Error(OPAQUE) }),
    }),
  );

const stringCause: Server = (request) =>
  Effect.fail(
    new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({ request, cause: OPAQUE }),
    }),
  );

const canaries = [TOKEN, OPAQUE];

describe("inventory retained telemetry", () => {
  for (const [label, server, token, expected] of [
    ["a successful listing", served, Effect.succeed(Redacted.make(TOKEN)), null],
    [
      "a refused listing",
      refusing,
      Effect.succeed(Redacted.make(TOKEN)),
      Inventory.InventoryFailed.make({ route: "/workers/scripts", reason: "status", status: 503 }),
    ],
    [
      "an unreadable body",
      garbled,
      Effect.succeed(Redacted.make(TOKEN)),
      Inventory.InventoryFailed.make({ route: "/workers/scripts", reason: "body", status: 200 }),
    ],
    [
      "a transport Error",
      broken,
      Effect.succeed(Redacted.make(TOKEN)),
      Inventory.InventoryFailed.make({ route: "/workers/scripts", reason: "transport", status: null }),
    ],
    [
      "a transport string cause",
      stringCause,
      Effect.succeed(Redacted.make(TOKEN)),
      Inventory.InventoryFailed.make({ route: "/workers/scripts", reason: "transport", status: null }),
    ],
    [
      "a credential resolution defect",
      served,
      Effect.die(new Error(`${OPAQUE} ${TOKEN}`)),
      Inventory.InventoryFailed.make({ route: "credentials", reason: "credentials", status: null }),
    ],
  ] as const) {
    it.effect(`${label} leaves no credential or opaque detail in retained spans`, () =>
      Effect.gen(function* () {
        const spans: globalThis.Array<Tracer.NativeSpan> = [];

        const tracer = Tracer.make({
          span(options) {
            const span = new Tracer.NativeSpan(options);
            spans.push(span);

            return span;
          },
        });

        const client = HttpClient.make(server);

        const exit = yield* Inventory.readInventory(STACK, STAGE).pipe(
          Effect.withSpan("inventory-owner"),
          Effect.exit,
          withCredentials(token),
          Effect.provideService(HttpClient.HttpClient, client),
          Effect.provideService(State, InMemoryService()),
          Effect.provideService(HttpClient.TracerHeaderFilter, () => true),
          Effect.provideService(Tracer.Tracer, tracer),
        );

        if (expected === null) {
          assert(Exit.isSuccess(exit));
          expect(exit.value.inventory.scripts).toEqual([]);
        } else {
          assert(Exit.isFailure(exit));
          expect(Cause.squash(exit.cause)).toEqual(expected);
        }

        expect(
          RetainedCanaries.retainedCanaries(
            Array.map(spans, (span) => ({
              name: span.name,
              attributes: span.attributes,
              events: span.events,
              status: span.status,
            })),
            canaries,
          ),
        ).toEqual([]);

        const named = () => Array.flatMap(spans, (span) => (span.name === "state_store.init" ? [] : [span.name]));

        expect(named()).toEqual(["inventory-owner"]);

        const ordinary = yield* HttpClient.make(served)
          .get("https://ordinary.example/workers/scripts")
          .pipe(Effect.provideService(Tracer.Tracer, tracer));

        expect(ordinary.status).toBe(200);
        expect(named()).toEqual(["inventory-owner", "GET"]);
      }),
    );
  }

  it.effect("an environment resolution defect becomes a typed failure without its detail", () =>
    Effect.gen(function* () {
      const exit = yield* Inventory.readInventory(STACK, STAGE).pipe(
        Effect.exit,
        Effect.provideService(Cloudflare.CloudflareEnvironment, Effect.die(new Error(OPAQUE))),
        withCredentials(Effect.succeed(Redacted.make(TOKEN))),
        Effect.provideService(HttpClient.HttpClient, HttpClient.make(served)),
        Effect.provideService(State, InMemoryService()),
      );

      assert(Exit.isFailure(exit));
      expect(Cause.squash(exit.cause)).toEqual(
        Inventory.InventoryFailed.make({ route: "environment", reason: "environment", status: null }),
      );
      expect(RetainedCanaries.retainedCanaries(exit, canaries)).toEqual([]);
    }),
  );
});

describe("exact target verification", () => {
  const targets =
    (status: number): Server =>
    (request) =>
      Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status })));

  const verified = (status: number) =>
    Inventory.requireTargetsGone(["pvplacement-e2placement"], ["owned-namespace"]).pipe(
      withCredentials(Effect.succeed(Redacted.make(TOKEN))),
      Effect.provideService(HttpClient.HttpClient, HttpClient.make(targets(status))),
    );

  it.effect("404 for every target is absence", () =>
    Effect.gen(function* () {
      const statuses = yield* verified(404);

      expect(statuses).toEqual({
        scripts: [{ script: "pvplacement-e2placement", status: 404 }],
        namespaces: [{ namespace: "owned-namespace", status: 404 }],
      });
    }),
  );

  for (const status of [401, 403, 301, 429, 500, 503]) {
    it.effect(`${status} is never absence, and a simultaneous work failure survives`, () =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          Lifecycle.runOwned({
            baseline: Effect.succeed({ scripts: [], namespaces: [], stateResources: [] }),
            started: Effect.void,
            work: Effect.fail(
              Inventory.InventoryFailed.make({ route: "/control/phase", reason: "status", status: 502 }),
            ),
            destroy: Effect.void,
            verify: Effect.as(verified(status), { scripts: [], namespaces: [], stateResources: [] }),
            evidence: () => Effect.void,
            budget: Duration.minutes(5),
          }),
        );

        assert(Exit.isFailure(exit));
        expect(Cause.squash(exit.cause)).toEqual(
          Lifecycle.OwnedRunFailed.make({
            failed: ["work", "verify"],
            failures: [
              {
                stage: "work",
                kind: "failure",
                known: Inventory.InventoryFailed.make({ route: "/control/phase", reason: "status", status: 502 }),
              },
              {
                stage: "verify",
                kind: "failure",
                known: Inventory.TargetsRemain.make({
                  targets: [
                    { kind: "script", id: "pvplacement-e2placement", status },
                    { kind: "namespace", id: "owned-namespace", status },
                  ],
                }),
              },
            ],
          }),
        );
      }),
    );
  }
});
