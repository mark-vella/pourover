import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as PlanetscaleApi from "@distilled.cloud/planetscale";
import { Credentials } from "@distilled.cloud/planetscale/Credentials";

import { InventoryFailed } from "./auth-hyperdrive-rotation/Inventory.ts";

const listOperation = "list PlanetScale databases";

const pageSize = 100;

const unique = (values: ReadonlyArray<string>) => Array.dedupe(values).length === values.length;

const CompleteFirstPage = Schema.Struct({
  type: Schema.Literal("list"),
  current_page: Schema.Literal(1),
  per_page: Schema.Int.check(Schema.isGreaterThan(0)),
  next_page: Schema.Null,
  next_page_url: Schema.Null,
  prev_page: Schema.Null,
  prev_page_url: Schema.Null,
  total_count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  total_pages: Schema.Literals([0, 1]),
  data: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
}).check(
  Schema.makeFilter(
    ({ per_page, total_count, total_pages, data }) =>
      data.length === total_count &&
      data.length <= per_page &&
      (total_pages === 1 || total_count === 0) &&
      unique(Array.map(data, ({ id }) => id)) &&
      unique(Array.map(data, ({ name }) => name)),
  ),
);

const decodeCompleteFirstPage = Schema.decodeUnknownEffect(CompleteFirstPage);

const failedAt = (status: Option.Option<number>, unparsed: boolean) =>
  InventoryFailed.make({
    operation: listOperation,
    status: Option.getOrNull(status),
    phase: Option.match(status, {
      onNone: () => "transport",
      onSome: (code) => (code < 200 || code >= 300 ? "status" : unparsed ? "decode" : "body"),
    }),
  });

const safely = <E>(cause: Cause.Cause<E>, safe: (unparsed: boolean) => InventoryFailed) =>
  Effect.failCause(
    Cause.fromReasons(
      Array.map(cause.reasons, (reason) => {
        if (Cause.isInterruptReason(reason)) {
          return reason;
        }

        return Cause.isFailReason(reason)
          ? Cause.makeFailReason(safe(Predicate.isTagged(reason.error, "PlanetScaleParseError")))
          : Cause.makeDieReason(safe(false));
      }),
    ),
  );

export const fixtureDatabases = Effect.fnUntraced(function* (organization: string, prefix: string) {
  const resolve = yield* Credentials;

  const credentials = yield* resolve.pipe(
    Effect.catchCause((cause) =>
      safely(cause, () => InventoryFailed.make({ operation: listOperation, status: null, phase: "credentials" })),
    ),
  );

  const client = yield* HttpClient.HttpClient;
  const status = yield* Ref.make(Option.none<number>());

  const observed = client.pipe(
    HttpClient.tapRequest(() => Ref.set(status, Option.none())),
    HttpClient.tap((response) => Ref.set(status, Option.some(response.status))),
  );

  const page = yield* PlanetscaleApi.listDatabases({ organization, q: prefix, page: 1, per_page: pageSize }).pipe(
    Effect.provideService(Credentials, Effect.succeed(credentials)),
    Effect.provideService(HttpClient.HttpClient, observed),
    // @distilled.cloud/core 1.0.0-rc.18 records its own operation span, which ends with the raw request and answer.
    Effect.withTracerEnabled(false),
    Effect.catchCause((cause) =>
      Ref.get(status).pipe(Effect.flatMap((seen) => safely(cause, (unparsed) => failedAt(seen, unparsed)))),
    ),
  );

  const complete = yield* decodeCompleteFirstPage(page).pipe(
    Effect.mapError(() => InventoryFailed.make({ operation: listOperation, status: 200, phase: "pagination" })),
  );

  return Function.pipe(
    complete.data,
    Array.map(({ name }) => name),
    Array.filter((name) => String.startsWith(prefix)(name)),
  );
});
