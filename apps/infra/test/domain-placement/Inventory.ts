import { State } from "alchemy/State/State";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Match from "effect/Match";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";

import type { Inventory } from "./Lifecycle.ts";

export class InventoryFailed extends Schema.TaggedError<InventoryFailed, { readonly brand: unique symbol }>()(
  "InventoryFailed",
  {
    route: Schema.String,
    reason: Schema.Literals(["credentials", "environment", "transport", "status", "body", "pagination"]),
    status: Schema.NullOr(Schema.Int),
  },
) {}

export class TargetsRemain extends Schema.TaggedError<TargetsRemain, { readonly brand: unique symbol }>()(
  "TargetsRemain",
  {
    targets: Schema.Array(
      Schema.Struct({ kind: Schema.Literals(["script", "namespace"]), id: Schema.String, status: Schema.Int }),
    ),
  },
) {}

const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0));

const CountInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const Script = Schema.Struct({ id: Schema.String });

const ScriptList = Schema.Struct({
  success: Schema.Literal(true),
  result: Schema.Array(Script),
  result_info: Schema.Struct({
    count: Schema.optional(CountInt),
    total_count: Schema.optional(CountInt),
    total_pages: Schema.optional(CountInt),
  }).pipe(Schema.NullOr, Schema.optional),
});

const Namespace = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  script: Schema.String.pipe(Schema.NullOr, Schema.optional),
});

const NamespacePage = Schema.Struct({
  success: Schema.Literal(true),
  result: Schema.Array(Namespace),
  result_info: Schema.Struct({
    page: PositiveInt,
    per_page: PositiveInt,
    count: CountInt,
    total_count: Schema.optional(CountInt),
    total_pages: Schema.optional(CountInt),
  }),
});

const DurableObjectEntry = Schema.Struct({ id: Schema.String, hasStoredData: Schema.optional(Schema.Boolean) });

const PER_PAGE = 100;

const OBJECT_LIMIT = 1000;

const MAX_PAGES = 20;

const resolved = <A, E, R>(effect: Effect.Effect<A, E, R>, failure: InventoryFailed) =>
  Effect.catchCause(effect, (cause) => (Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.fail(failure)));

const api = Effect.gen(function* () {
  const resolveCredentials = yield* Cloudflare.Credentials;
  const resolveEnvironment = yield* Cloudflare.CloudflareEnvironment;

  const credentials = yield* resolved(
    resolveCredentials,
    InventoryFailed.make({ route: "credentials", reason: "credentials", status: null }),
  );

  const environment = yield* resolved(
    resolveEnvironment,
    InventoryFailed.make({ route: "environment", reason: "environment", status: null }),
  );

  const token = Match.value(credentials).pipe(
    Match.when({ type: "oauth" }, ({ accessToken }) => accessToken),
    Match.when({ type: "apiToken" }, ({ apiToken }) => apiToken),
    Match.orElse(() => undefined),
  );

  if (token === undefined) {
    return yield* InventoryFailed.make({ route: "credentials", reason: "credentials", status: null });
  }

  const account = `${credentials.apiBaseUrl}/accounts/${environment.accountId}`;

  const get = (route: string) =>
    HttpClient.execute(HttpClientRequest.get(`${account}${route}`).pipe(HttpClientRequest.bearerToken(token))).pipe(
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      Effect.mapError(() => InventoryFailed.make({ route, reason: "transport", status: null })),
    );

  const decoded = <S extends Schema.Top>(route: string, schema: S) =>
    get(route).pipe(
      Effect.filterOrElse(
        (response) => response.status === 200,
        (response) => Effect.fail(InventoryFailed.make({ route, reason: "status", status: response.status })),
      ),
      Effect.flatMap((response) => response.json),
      Effect.flatMap(Schema.decodeUnknownEffect(schema)),
      Effect.mapError((error) =>
        Schema.is(InventoryFailed)(error) ? error : InventoryFailed.make({ route, reason: "body", status: 200 }),
      ),
    );

  const scripts = Effect.gen(function* () {
    const route = "/workers/scripts";
    const body = yield* decoded(route, ScriptList);
    const info = body.result_info;
    const count = body.result.length;
    const distinct = new Set(Array.map(body.result, ({ id }) => id)).size;

    const complete =
      distinct === count &&
      (info?.count ?? count) === count &&
      (info?.total_count ?? count) === count &&
      (info?.total_pages ?? 1) <= 1;

    if (!complete) {
      return yield* InventoryFailed.make({ route, reason: "pagination", status: 200 });
    }

    return body.result;
  });

  const namespaces = Effect.gen(function* () {
    const route = "/workers/durable_objects/namespaces";
    const all: globalThis.Array<typeof Namespace.Type> = [];
    const ids = new Set<string>();
    const incomplete = InventoryFailed.make({ route, reason: "pagination", status: 200 });
    let opening: typeof NamespacePage.Type.result_info | undefined;

    for (let page = 1; page <= MAX_PAGES; page++) {
      const body = yield* decoded(`${route}?page=${page}&per_page=${PER_PAGE}`, NamespacePage);
      const info = body.result_info;
      const first = opening ?? info;

      opening = first;

      const totals =
        info.total_count === undefined ||
        info.total_pages === undefined ||
        info.total_pages === Math.ceil(info.total_count / info.per_page) ||
        (info.total_count === 0 && info.total_pages === 1);

      const advertisedPages = info.total_pages;
      const length = body.result.length;

      const pageBounds =
        advertisedPages === undefined ||
        (advertisedPages === 0
          ? page === 1 && length === 0
          : page <= advertisedPages &&
            (length > 0 || (page === 1 && advertisedPages === 1)) &&
            (page === advertisedPages || length === info.per_page));

      const consistent =
        totals &&
        pageBounds &&
        info.page === page &&
        info.count === body.result.length &&
        body.result.length <= info.per_page &&
        info.per_page === first.per_page &&
        info.total_count === first.total_count &&
        info.total_pages === first.total_pages;

      if (!consistent) {
        return yield* incomplete;
      }

      for (const namespace of body.result) {
        if (ids.has(namespace.id)) {
          return yield* incomplete;
        }

        ids.add(namespace.id);
        all.push(namespace);
      }

      const total = info.total_count;
      const lastAdvertisedPage = advertisedPages !== undefined && page === Math.max(1, advertisedPages);

      if (lastAdvertisedPage) {
        if (total !== undefined && all.length !== total) {
          return yield* incomplete;
        }

        return all;
      }

      if (total === undefined ? body.result.length === 0 : all.length === total) {
        return all;
      }

      if (total !== undefined && (all.length > total || body.result.length === 0)) {
        return yield* incomplete;
      }
    }

    return yield* incomplete;
  });

  const status = (route: string) => Effect.map(get(route), (response) => response.status);

  const objects = (namespace: string) => {
    const route = `/workers/durable_objects/namespaces/${namespace}/objects`;

    return decoded(
      `${route}?limit=${OBJECT_LIMIT}`,
      Schema.Struct({
        success: Schema.Literal(true),
        result: Schema.Array(DurableObjectEntry),
        result_info: Schema.Struct({
          cursor: Schema.String.pipe(Schema.NullOr, Schema.optional),
          cursors: Schema.Struct({ after: Schema.String.pipe(Schema.NullOr, Schema.optional) }).pipe(
            Schema.NullOr,
            Schema.optional,
          ),
        }).pipe(Schema.NullOr, Schema.optional),
      }),
    ).pipe(
      Effect.filterOrFail(
        (body) => (body.result_info?.cursor ?? "") === "" && (body.result_info?.cursors?.after ?? "") === "",
        () => InventoryFailed.make({ route, reason: "pagination", status: 200 }),
      ),
      Effect.map((body) => body.result),
    );
  };

  return { accountId: environment.accountId, scripts, namespaces, status, objects };
});

/**
 * Lists what `stack` owns: Alchemy starts a generated Worker name with the stack name in lowercase
 * (`alchemy/src/PhysicalName.ts:61-68`), and a namespace is named after its script.
 */
export const readInventory = Effect.fnUntraced(function* (stack: string, stage: string) {
  const owned = String.toLowerCase(stack);

  const isOwned = (name: string | null | undefined) =>
    Predicate.isNotNullish(name) && Function.pipe(name, String.toLowerCase, String.includes(owned));

  const listing = yield* api;
  const scripts = yield* listing.scripts;
  const namespaces = yield* listing.namespaces;
  const resolveState = yield* State;
  const state = yield* resolveState;

  const stages = yield* state
    .listStages(stack)
    .pipe(Effect.mapError(() => InventoryFailed.make({ route: "state:stages", reason: "transport", status: null })));

  const resources = yield* state
    .list({ stack, stage })
    .pipe(Effect.mapError(() => InventoryFailed.make({ route: "state:resources", reason: "transport", status: null })));

  const inventory: Inventory = {
    scripts: Function.pipe(
      scripts,
      Array.map(({ id }) => id),
      Array.filter(isOwned),
    ),
    namespaces: Function.pipe(
      namespaces,
      Array.filter(({ name, script }) => isOwned(name) || isOwned(script)),
      Array.map(({ id, name, script }) => ({ id, name, script: script ?? null })),
    ),
    stateResources: [...Array.map(stages, (name) => `stage:${name}`), ...resources],
  };

  return {
    inventory,
    accountId: listing.accountId,
    counts: { scripts: scripts.length, namespaces: namespaces.length },
  };
});

const targetStatuses = Effect.fnUntraced(function* (scripts: ReadonlyArray<string>, namespaces: ReadonlyArray<string>) {
  const { status } = yield* api;

  const scriptStatuses = yield* Effect.forEach(
    scripts,
    (name) => Effect.map(status(`/workers/scripts/${name}`), (code) => ({ script: name, status: code })),
    { concurrency: 1 },
  );

  const namespaceStatuses = yield* Effect.forEach(
    namespaces,
    (id) =>
      Effect.map(status(`/workers/durable_objects/namespaces/${id}/objects?limit=1`), (code) => ({
        namespace: id,
        status: code,
      })),
    { concurrency: 1 },
  );

  return { scripts: scriptStatuses, namespaces: namespaceStatuses };
});

export const requireTargetsGone = Effect.fnUntraced(function* (
  scripts: ReadonlyArray<string>,
  namespaces: ReadonlyArray<string>,
) {
  const statuses = yield* targetStatuses(scripts, namespaces);

  const remaining = Array.filter(
    [
      ...Array.map(statuses.scripts, ({ script, status }) => ({ kind: "script" as const, id: script, status })),
      ...Array.map(statuses.namespaces, ({ namespace, status }) => ({
        kind: "namespace" as const,
        id: namespace,
        status,
      })),
    ],
    ({ status }) => status !== 404,
  );

  if (Array.isReadonlyArrayNonEmpty(remaining)) {
    return yield* TargetsRemain.make({ targets: remaining });
  }

  return statuses;
});

/**
 * Cloudflare's object list for one namespace. In the E2 run it returned no objects for every namespace while in-object
 * observations proved objects existed, so an empty result is not evidence that a namespace holds no data.
 */
export const listedObjects = (namespace: string) => Effect.flatMap(api, ({ objects }) => objects(namespace));
