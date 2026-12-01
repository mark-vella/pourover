import * as Effect from "effect/Effect";
import * as HttpApiError from "effect/http-api/HttpApiError";
import * as Headers from "effect/http/Headers";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { Authentication, AuthenticationUnavailable, CurrentActor } from "@pourover/api/Me";

import { ActorLookup } from "../auth/ActorLookup.ts";

const make = Effect.gen(function* () {
  const lookup = yield* ActorLookup;

  return Authentication.of((httpEffect) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const cookie = Option.getOrElse(Headers.get(request.headers, "cookie"), () => "");

      const actor = yield* lookup.getActor({ cookie }).pipe(Effect.mapError(() => AuthenticationUnavailable.make({})));

      if (actor === null) {
        return yield* HttpApiError.Unauthorized.make({});
      }

      return yield* Effect.provideService(httpEffect, CurrentActor, actor);
    }),
  );
});

export const AuthenticationLive = Layer.effect(Authentication, make);
