import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as String from "effect/String";

import * as Domain from "@alchemy.run/domain";
import type * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";

import { Counters, CountersLive, serve } from "../local/domain-jurisdiction/model.ts";
import { PlacementLog, observedPlatform } from "./NativeObservation.ts";

export const CAPABILITY_HEADER = "x-e2-capability";

export class CardApi extends Domain.Api("CardApi", {
  model: Counters,
  commands: [],
  views: [],
  streams: ["CounterCard"],
}) {}

export class EchoApi extends Domain.Api("EchoApi", {
  model: Counters,
  commands: ["Touch"],
  views: [],
  streams: [],
}) {}

export const placementLive = (factory: ReturnType<typeof DomainCloudflare.layerDurableObjects>) =>
  CountersLive.pipe(Layer.provide(observedPlatform(factory)));

const isCapability = (expected: Option.Option<Redacted.Redacted>, given: string | undefined) =>
  Option.isSome(expected) && given !== undefined && Redacted.value(expected.value) === given;

export const placementEntry = Effect.gen(function* () {
  const capability = yield* Config.option(Config.Redacted("E2_CAPABILITY"));
  const phase = yield* Config.String("E2_PHASE").pipe(Config.withDefault("plan"));
  const counters = yield* serve(() => []);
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

      if (!String.startsWith("/control/")(path)) {
        return yield* counters.fetch;
      }

      if (!isCapability(capability, request.headers[CAPABILITY_HEADER])) {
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
