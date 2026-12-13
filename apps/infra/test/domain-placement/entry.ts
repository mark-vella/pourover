import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as String from "effect/String";

import * as Domain from "@alchemy.run/domain";
import type * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";

import * as Model from "../local/domain-jurisdiction/model.ts";
import { PlacementLog, observedPlatform } from "./NativeObservation.ts";

/** Request header name carrying the shared capability token for placement control endpoints. */
export const CAPABILITY_HEADER = "x-e2-capability";

/** Domain API exposing the `CounterCard` stream on the placement probe Worker. */
export class CardApi extends Domain.Api("CardApi", {
  model: Model.Counters,
  commands: [],
  views: [],
  streams: ["CounterCard"],
}) {}

/** Domain API exposing the `Touch` command on the placement probe Worker. */
export class EchoApi extends Domain.Api("EchoApi", {
  model: Model.Counters,
  commands: ["Touch"],
  views: [],
  streams: [],
}) {}

/** Builds the `Counters` Domain layer instrumented with native placement observation. */
export const placementLive = (factory: ReturnType<typeof DomainCloudflare.layerDurableObjects>) =>
  Model.CountersLive.pipe(Layer.provide(observedPlatform(factory)));

const isCapability = (maybeExpected: Option.Option<Redacted.Redacted>, given: string | undefined) =>
  Option.isSome(maybeExpected) && given !== undefined && Redacted.value(maybeExpected.value) === given;

/** Effect producing the fetch handler shared by all domain-placement probe Workers. */
export const placementEntry = Effect.gen(function* () {
  const maybeCapability = yield* Config.option(Config.Redacted("E2_CAPABILITY"));
  const phase = yield* Config.String("E2_PHASE").pipe(Config.withDefault("plan"));
  const counters = yield* Model.serve(() => []);
  const cards = yield* CardApi;
  const echoes = yield* EchoApi;
  const logs = yield* PlacementLog;

  return {
    fetch: Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const path = new URL(request.url, "http://localhost").pathname;

      if (path === "/cards") {
        return yield* cards.fetch;
      }

      // A socket opens `/echoes`; the HTTP protocol posts to `/echoes/`, because `prependUrl` joins the protocol's URL
      // with the request's empty path through a slash (`effect/src/http/HttpClientRequest.ts:827-836`, `:875-885`).
      if (path === "/echoes" || path === "/echoes/") {
        return yield* echoes.fetch;
      }

      if (!Function.pipe(path, String.startsWith("/control/"))) {
        return yield* counters.fetch;
      }

      if (!isCapability(maybeCapability, request.headers[CAPABILITY_HEADER])) {
        return HttpServerResponse.empty({ status: 403 });
      }

      if (path === "/control/phase") {
        return yield* HttpServerResponse.json({ phase });
      }

      if (path === "/control/observations") {
        const observations = yield* logs.jurisdiction("eu").getByName("log").list();

        return yield* HttpServerResponse.json(observations);
      }

      return HttpServerResponse.empty({ status: 404 });
    }),
  };
});
