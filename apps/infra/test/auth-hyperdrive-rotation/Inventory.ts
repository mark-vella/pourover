import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";

// Alchemy starts a generated physical name with the stack name, lowercased where the service requires it
// (`alchemy/src/PhysicalName.ts:61-68`).
export const physicalPrefix = "pvrotation";

export class InventoryFailed extends Schema.TaggedError<InventoryFailed, { readonly brand: unique symbol }>()(
  "Rotation.InventoryFailed",
  {
    operation: Schema.String,
    status: Schema.NullOr(Schema.Int),
    phase: Schema.Literals(["credentials", "transport", "status", "body", "decode", "pagination"]),
  },
) {}

const Reported = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(Schema.NullOr, Schema.optional);

const ResultInfo = Schema.Struct({
  page: Reported,
  per_page: Reported,
  count: Reported,
  total_count: Reported,
  total_pages: Reported,
});

const Page = <Item extends Schema.Top>(item: Item) =>
  Schema.Struct({
    success: Schema.Literal(true),
    result: Schema.Array(item),
    result_info: ResultInfo.pipe(Schema.NullOr, Schema.optional),
  });

const Script = Schema.Struct({ id: Schema.String });

const HyperdriveConfig = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  origin: Schema.Struct({ host: Schema.String, port: Schema.optional(Schema.Finite), user: Schema.String }),
});

const Namespace = Schema.Struct({ id: Schema.String, title: Schema.String });

const HyperdriveOne = Schema.Struct({ success: Schema.Literal(true), result: HyperdriveConfig });

export const withCloudflareApi = Effect.provide(Layer.mergeAll(Cloudflare.fromProfile(), FetchHttpClient.layer));

const cloudflareGet = Effect.fnUntraced(function* (operation: string, path: string) {
  const environment = yield* Cloudflare.CloudflareEnvironment;

  const credentials = yield* environment.pipe(
    Effect.catchCause((cause) =>
      Effect.failCause(
        Cause.fromReasons<never>(
          Array.map(cause.reasons, (reason) =>
            Cause.isInterruptReason(reason)
              ? reason
              : Cause.makeDieReason(InventoryFailed.make({ operation, status: null, phase: "credentials" })),
          ),
        ),
      ),
    ),
  );

  const client = yield* HttpClient.HttpClient;

  if (credentials.type === "apiKey") {
    return yield* Effect.die(
      "The deploying profile uses an API key; this fixture reads Cloudflare with a bearer token.",
    );
  }

  const token = credentials.type === "oauth" ? credentials.accessToken : credentials.apiToken;

  const request = HttpClientRequest.get(
    `https://api.cloudflare.com/client/v4/accounts/${credentials.accountId}${path}`,
  ).pipe(HttpClientRequest.bearerToken(Redacted.value(token)));

  return yield* client.execute(request).pipe(
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.mapError(() => InventoryFailed.make({ operation, status: null, phase: "transport" })),
  );
});

const decodeOk = <S extends Schema.Top>(
  operation: string,
  response: HttpClientResponse.HttpClientResponse,
  schema: S,
): Effect.Effect<S["Type"], InventoryFailed, S["DecodingServices"]> =>
  response.status === 200
    ? response.json.pipe(
        Effect.mapError(() => InventoryFailed.make({ operation, status: 200, phase: "body" })),
        Effect.flatMap((body) =>
          Schema.decodeEffect(schema)(body).pipe(
            Effect.mapError(() => InventoryFailed.make({ operation, status: 200, phase: "decode" })),
          ),
        ),
      )
    : Effect.fail(InventoryFailed.make({ operation, status: response.status, phase: "status" }));

const incomplete = (operation: string) => InventoryFailed.make({ operation, status: 200, phase: "pagination" });

type Promised = {
  readonly perPage: number | undefined;
  readonly totalCount: number | undefined;
  readonly totalPages: number | undefined;
};

const nothingPromised: Promised = { perPage: undefined, totalCount: undefined, totalPages: undefined };

type Served = {
  readonly number: number;
  readonly items: number;
  readonly info: typeof ResultInfo.Type | null | undefined;
};

const agrees = (promised: number | undefined, reported: number | undefined) =>
  promised === undefined || reported === undefined || promised === reported;

const reconcile = (promised: Promised, { number, items, info }: Served): Option.Option<Promised> => {
  const page = info?.page ?? undefined;
  const count = info?.count ?? undefined;

  const reported: Promised = {
    perPage: info?.per_page ?? undefined,
    totalCount: info?.total_count ?? undefined,
    totalPages: info?.total_pages ?? undefined,
  };

  const kept: Promised = {
    perPage: promised.perPage ?? reported.perPage,
    totalCount: promised.totalCount ?? reported.totalCount,
    totalPages: promised.totalPages ?? reported.totalPages,
  };

  const unchanged =
    agrees(promised.perPage, reported.perPage) &&
    agrees(promised.totalCount, reported.totalCount) &&
    agrees(promised.totalPages, reported.totalPages);

  const describesThisPage = agrees(number, page) && agrees(items, count);

  const fits =
    (kept.perPage === undefined || items <= kept.perPage) &&
    (kept.totalPages === undefined || items === 0 || number <= kept.totalPages);

  return unchanged && describesThisPage && fits ? Option.some(kept) : Option.none();
};

const covers = (promised: Promised, pagesRead: number, collected: number) => {
  const emptyAsOnePage = collected === 0 && promised.totalPages === 1;

  return (
    (promised.totalCount === undefined || collected === promised.totalCount) &&
    (promised.totalPages === undefined || pagesRead >= promised.totalPages || emptyAsOnePage)
  );
};

const finish = <A>(operation: string, complete: boolean, listed: A) =>
  complete ? Effect.succeed(listed) : Effect.fail(incomplete(operation));

const pageLimit = 50;

// The pinned SDK lists Workers in one response and Hyperdrive configs and KV namespaces page by page. Its page
// traversal stops at an empty page, at `total_pages`, or at a short page that reaches `total_count`, and never fails
// when the pages it read fall short of those totals. It types `page`, `per_page`, `count`, `total_count` and
// `total_pages` as independently optional (`@distilled.cloud/cloudflare` `services/workers.ts:17263`,
// `services/hyperdrive.ts:980`, `services/kv.ts:741`, `pagination.ts:29-37`, `:75-124`).
const listAll = Effect.fnUntraced(function* <Item extends { readonly id: string }, Encoded>(
  operation: string,
  path: string,
  item: Schema.Codec<Item, Encoded>,
  mode: "single" | "page",
) {
  if (mode === "single") {
    const response = yield* cloudflareGet(operation, path);
    const page = yield* decodeOk(operation, response, Page(item));
    const items = page.result.length;

    if (new Set(Array.map(page.result, ({ id }) => id)).size !== items) {
      return yield* incomplete(operation);
    }

    const served = { number: 1, items, info: page.result_info };

    const complete = Option.exists(reconcile(nothingPromised, served), (kept) =>
      covers(kept, Math.min(items, 1), items),
    );

    return yield* finish(operation, complete, page.result);
  }

  const collected: globalThis.Array<Item> = [];
  const seen = new Set<string>();
  let promised = nothingPromised;

  for (let number = 1; number <= pageLimit; number++) {
    const response = yield* cloudflareGet(operation, `${path}?page=${number}&per_page=100`);
    const page = yield* decodeOk(operation, response, Page(item));
    const items = page.result.length;
    const kept = reconcile(promised, { number, items, info: page.result_info });

    if (Option.isNone(kept)) {
      return yield* incomplete(operation);
    }

    if (items === 0) {
      return yield* finish(operation, covers(kept.value, number - 1, collected.length), collected);
    }

    for (const entry of page.result) {
      if (seen.has(entry.id)) {
        return yield* incomplete(operation);
      }

      seen.add(entry.id);
      collected.push(entry);
    }

    if (collected.length === kept.value.totalCount) {
      return yield* finish(operation, covers(kept.value, number, collected.length), collected);
    }

    promised = kept.value;
  }

  return yield* incomplete(operation);
});

export const cloudflareInventoryFor = Effect.fnUntraced(function* (prefix: string) {
  const matchesPrefix = (name: string) => Function.pipe(name, String.toLowerCase, String.startsWith(prefix));
  const scripts = yield* listAll("list Workers scripts", "/workers/scripts", Script, "single");
  const hyperdrives = yield* listAll("list Hyperdrive configs", "/hyperdrive/configs", HyperdriveConfig, "page");
  const namespaces = yield* listAll("list KV namespaces", "/storage/kv/namespaces", Namespace, "page");

  return {
    scripts: Function.pipe(
      scripts,
      Array.map(({ id }) => id),
      Array.filter(matchesPrefix),
    ),
    hyperdrives: Function.pipe(
      hyperdrives,
      Array.filter(({ name }) => matchesPrefix(name)),
      Array.map(({ id, name }) => ({ id, name })),
    ),
    namespaces: Function.pipe(
      namespaces,
      Array.filter(({ title }) => matchesPrefix(title)),
      Array.map(({ id, title }) => ({ id, title })),
    ),
  };
});

export const cloudflareInventory = cloudflareInventoryFor(physicalPrefix);

export type Inventory = Effect.Success<typeof cloudflareInventory>;

const presence = Effect.fnUntraced(function* (operation: string, path: string) {
  const response = yield* cloudflareGet(operation, path);

  switch (response.status) {
    case 200:
      return "present" as const;
    case 404:
      return "absent" as const;
    default:
      return yield* InventoryFailed.make({ operation, status: response.status, phase: "status" });
  }
});

export const scriptPresence = (name: string) => presence("get Worker script", `/workers/scripts/${name}/settings`);

export const hyperdriveConfig = Effect.fnUntraced(function* (id: string) {
  const operation = "get Hyperdrive config";
  const response = yield* cloudflareGet(operation, `/hyperdrive/configs/${id}`);

  if (response.status === 404) {
    return { status: 404, origin: null };
  }

  const { result } = yield* decodeOk(operation, response, HyperdriveOne);

  return {
    status: 200,
    origin: { user: result.origin.user, host: result.origin.host, port: result.origin.port ?? null },
  };
});

export type Targets = { readonly scripts: ReadonlySet<string>; readonly hyperdrives: ReadonlySet<string> };

export const remainingCloudflare = Effect.fnUntraced(function* (targets: Targets, prefix = physicalPrefix) {
  const inventory = yield* cloudflareInventoryFor(prefix);

  const scripts = yield* Effect.forEach(
    [...targets.scripts],
    (name) => scriptPresence(name).pipe(Effect.map((seen) => ({ name, seen }))),
    { concurrency: 1 },
  );

  const hyperdrives = yield* Effect.forEach(
    [...targets.hyperdrives],
    (id) =>
      hyperdriveConfig(id).pipe(Effect.map(({ status }) => ({ id, seen: status === 404 ? "absent" : "present" }))),
    { concurrency: 1 },
  );

  const leftover = new Set([
    ...inventory.scripts,
    ...Array.map(inventory.hyperdrives, ({ id }) => id),
    ...Array.map(inventory.namespaces, ({ id }) => id),
    ...Function.pipe(
      scripts,
      Array.filter(({ seen }) => seen === "present"),
      Array.map(({ name }) => name),
    ),
    ...Function.pipe(
      hyperdrives,
      Array.filter(({ seen }) => seen === "present"),
      Array.map(({ id }) => id),
    ),
  ]);

  return { inventory, scripts, hyperdrives, leftover: [...leftover] };
});

const ServiceBinding = Schema.Struct({
  type: Schema.Literal("service"),
  name: Schema.String,
  service: Schema.NonEmptyString,
});

const HyperdriveBinding = Schema.Struct({
  type: Schema.Literal("hyperdrive"),
  name: Schema.String,
  id: Schema.NonEmptyString,
});

const OtherBinding = Schema.Struct({
  type: Schema.String.check(Schema.makeFilter((type) => type !== "service" && type !== "hyperdrive")),
  name: Schema.String,
});

const ScriptSettings = Schema.Struct({
  success: Schema.Literal(true),
  result: Schema.Struct({ bindings: Schema.Array(Schema.Union([ServiceBinding, HyperdriveBinding, OtherBinding])) }),
});

const isService = Schema.is(ServiceBinding);

const isHyperdrive = Schema.is(HyperdriveBinding);

const isOther = Schema.is(OtherBinding);

export const workerBindings = Effect.fnUntraced(function* (script: string) {
  const operation = "get Worker settings";
  const response = yield* cloudflareGet(operation, `/workers/scripts/${script}/settings`);
  const { result } = yield* decodeOk(operation, response, ScriptSettings);

  return {
    services: Function.pipe(
      result.bindings,
      Array.filter(isService),
      Array.map(({ name, service }) => ({ name, service })),
    ),
    hyperdrives: Function.pipe(
      result.bindings,
      Array.filter(isHyperdrive),
      Array.map(({ name, id }) => ({ name, id })),
    ),
    others: Function.pipe(
      result.bindings,
      Array.filter(isOther),
      Array.map(({ type, name }) => ({ type, name })),
    ),
  };
});
