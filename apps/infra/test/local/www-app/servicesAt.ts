import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Socket from "effect/socket/Socket";

import * as NodeWS from "@effect/platform-node/NodeWS";

import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { AuthSession } from "@pourover/www-app/service/AuthSession";
import { Onboarding } from "@pourover/www-app/service/Onboarding";

import { withProgressWatch } from "../../Scenario.ts";

const handshakeSending = (cookie: Option.Option<string>) =>
  Layer.effect(
    Socket.WebSocketConstructor,
    Effect.gen(function* () {
      const open = yield* Socket.WebSocketConstructor;

      return Option.match(cookie, {
        onNone: () => open,
        onSome:
          (value): typeof open =>
          (url) =>
            open(url, { headers: { cookie: value } }),
      });
    }),
  ).pipe(Layer.provide(NodeWS.layerWebSocketConstructor));

export const servicesAt = Effect.fnUntraced(function* (origin: string, userId: Option.Option<string>) {
  const http = yield* HttpClient.HttpClient;
  const cookie = Option.map(userId, (id) => `session=${id}`);

  const withSession = Option.match(cookie, {
    onNone: () => http,
    onSome: (value) => HttpClient.mapRequest(http, HttpClientRequest.setHeader("cookie", value)),
  });

  const context = yield* Layer.build(
    Layer.mergeAll(AuthSession.layerAt(origin), Onboarding.layerAt(origin)).pipe(
      Layer.provide(Layer.mergeAll(Layer.succeed(HttpClient.HttpClient, withSession), handshakeSending(cookie))),
    ),
  );

  const client = Context.get(context, ClientOnboardingApi.Client);

  return {
    authSession: Context.get(context, AuthSession),
    client,
    onboarding: withProgressWatch(Context.get(context, Onboarding), client),
  };
});
