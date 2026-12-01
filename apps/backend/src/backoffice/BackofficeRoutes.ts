import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";

import { BackofficeApi } from "@pourover/auth/BackofficeApi";

import { HttpApiPlatform } from "../api/HttpApiPlatform.ts";
import { Backoffice } from "./Backoffice.ts";

const BackofficeApiLive = HttpApiBuilder.group(BackofficeApi, "backoffice", (handlers) =>
  Effect.gen(function* () {
    const backoffice = yield* Backoffice;

    return handlers
      .handle("me", ({ request }) => backoffice.me({ request }))
      .handle("createEmployee", ({ request, payload }) => backoffice.createEmployee({ request, input: payload }));
  }),
);

const LoginRoutes = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const { forwardAuth } = yield* Backoffice;

    yield* router.add("*", "/api/auth/*", (request) => forwardAuth({ request }));
  }),
);

export const BackofficeRoutes = Layer.mergeAll(
  LoginRoutes,
  HttpApiBuilder.layer(BackofficeApi).pipe(Layer.provide(BackofficeApiLive), Layer.provide(HttpApiPlatform)),
);
