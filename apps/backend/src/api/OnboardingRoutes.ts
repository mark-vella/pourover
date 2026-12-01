import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as String from "effect/String";

import { OnboardingForward } from "./Forward.ts";

const isWebSocketUpgrade = (request: HttpServerRequest.HttpServerRequest) => {
  const upgrade = request.headers.upgrade;

  return upgrade !== undefined && String.toLowerCase(upgrade) === "websocket";
};

export const OnboardingRoutes = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const { forward } = yield* OnboardingForward;

    yield* router.add("POST", "/api/onboarding/client", (request) => forward({ request }));

    yield* router.add("GET", "/api/onboarding/client", (request) =>
      isWebSocketUpgrade(request) ? forward({ request }) : Effect.succeed(HttpServerResponse.empty({ status: 426 })),
    );
  }),
);
