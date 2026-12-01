import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import { Residue, UserRecords } from "@pourover/backend/test/scenarios/retention/RetentionWorld";
import { ScenarioDriver, notArrived } from "@pourover/backend/test/scenarios/ScenarioDriver";
import { CaseErasureResult } from "@pourover/onboarding/Client/CaseStore.external";
import { ClientOnboardingState } from "@pourover/onboarding/Client/ClientOnboardingState";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";

const pollEvery = Schedule.spaced("200 millis");

const Answer = Schema.Struct({ answer: Schema.String });

/** A fixture route that did not answer, answered a status other than 2xx, or answered what its codec refuses. */
class FixtureRouteFailed extends Schema.TaggedError<FixtureRouteFailed, { readonly brand: unique symbol }>()(
  "FixtureRouteFailed",
  { message: Schema.String, path: Schema.String, status: Schema.NullOr(Schema.Int) },
) {}

const routeFailed = (
  path: string,
  status: number | null,
  cause: HttpClientError.HttpClientError | Schema.SchemaError,
) =>
  FixtureRouteFailed.make({
    message: `GET ${path} ${status === null ? "got no answer" : `answered ${status}`}: ${cause._tag}: ${cause.message}`,
    path,
    status,
  });

/**
 * The full driver: one fixture Worker's routes (`case-retention/scenarioWorker.ts`), reached over HTTP. On local
 * workerd it waits on the real clock. It takes its `HttpClient` from its caller, so the drift test can serve the same
 * routes in process.
 */
export const fullDriver = (url: string) =>
  Layer.effect(
    ScenarioDriver,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const api = yield* ClientOnboardingApi.clientHttp(url);

      const getJson = <S extends Schema.Top>(path: string, schema: S) =>
        http.get(`${url}${path}`).pipe(
          Effect.mapError((error) => routeFailed(path, null, error)),
          Effect.flatMap((response) =>
            HttpClientResponse.filterStatusOk(response).pipe(
              Effect.flatMap(({ json }) => json),
              Effect.flatMap(Schema.decodeUnknownEffect(Schema.toCodecJson(schema))),
              Effect.mapError((error) => routeFailed(path, response.status, error)),
            ),
          ),
        );

      // A freshly deployed fixture can refuse its first requests, or answer them with an error, while workerd starts it.
      yield* getJson("/records/ready", UserRecords).pipe(
        Effect.retry({
          while: ({ status }) => status !== 200,
          schedule: Schedule.spaced("1 second"),
          times: 30,
        }),
        Effect.orDie,
      );

      return ScenarioDriver.of({
        api,
        settle: Effect.void,
        state: ({ userId }) => getJson(`/aggregate-state/${userId}`, ClientOnboardingState).pipe(Effect.orDie),
        records: ({ userId }) => getJson(`/records/${userId}`, UserRecords).pipe(Effect.orDie),
        retry: ({ userId }) =>
          getJson(`/retry/${userId}`, Answer).pipe(
            Effect.map(({ answer }) => answer),
            Effect.orDie,
          ),
        release: ({ userId }) =>
          getJson(`/release/${userId}`, Schema.Struct({ released: Schema.String })).pipe(Effect.asVoid, Effect.orDie),
        residue: ({ userId, through }) => getJson(`/residue/${userId}/${through}`, Residue).pipe(Effect.orDie),
        deliverToVersionZero: ({ userId }) =>
          getJson(`/deliver-v0/${userId}`, Schema.Struct({ delivered: Schema.String })).pipe(
            Effect.asVoid,
            Effect.orDie,
          ),
        eraseVersionZero: ({ userId }) => getJson(`/erase-v0/${userId}`, CaseErasureResult).pipe(Effect.orDie),
        until: Effect.fnUntraced(function* <A, E, R>({
          read,
          done,
          within,
        }: {
          readonly read: Effect.Effect<A, E, R>;
          readonly done: (value: A) => boolean;
          readonly within: Duration.Input;
        }) {
          const last = yield* Ref.make(Option.none<A>());

          return yield* read.pipe(
            Effect.tap((value) => Ref.set(last, Option.some(value))),
            Effect.repeat({ schedule: pollEvery, until: done }),
            Effect.timeoutOrElse({
              duration: within,
              orElse: () => Effect.flatMap(Ref.get(last), (seen) => Effect.die(notArrived(within, seen))),
            }),
          );
        }),
      });
    }),
  );
