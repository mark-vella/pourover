import * as Context from "effect/Context";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiError from "effect/http-api/HttpApiError";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";
import * as Schema from "effect/Schema";

import { Actor } from "@pourover/auth/Identity";

export class CurrentActor extends Context.Service<CurrentActor, Actor>()("@pourover/api/Me/CurrentActor") {}

export class AuthenticationUnavailable extends Schema.TaggedError<
  AuthenticationUnavailable,
  { readonly brand: unique symbol }
>()("AuthenticationUnavailable", {}, { httpApiStatus: 503 }) {}

export class Authentication extends HttpApiMiddleware.Service<Authentication, { provides: CurrentActor }>()(
  "@pourover/api/Authentication",
  { error: [HttpApiError.Unauthorized, AuthenticationUnavailable] },
) {}

export class Me extends HttpApiGroup.make("me")
  .add(HttpApiEndpoint.get("get", "/api/me", { success: Actor }))
  .middleware(Authentication) {}
