import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";

import { ClientCommandIdRefused } from "./ClientCommandId.ts";
import type { CurrentActor } from "./CurrentActor.context.ts";

export class Unauthorized extends Schema.TaggedError<Unauthorized, { readonly brand: unique symbol }>()(
  "Unauthorized",
  {},
  { httpApiStatus: 401, description: "Returned when the request carries no signed-in session; nothing runs." },
) {}

export class AuthenticationUnavailable extends Schema.TaggedError<
  AuthenticationUnavailable,
  { readonly brand: unique symbol }
>()(
  "AuthenticationUnavailable",
  {},
  {
    httpApiStatus: 503,
    description:
      "Returned when the session could not be checked, such as when the auth Worker is unreachable; nothing runs, and a retry may succeed.",
  },
) {}

/**
 * Provides the `CurrentActor` of the request's session, and refuses a payload `commandId` that is not a
 * `ClientCommandId` the actor owns.
 */
export class Session extends RpcMiddleware.Service<Session, { provides: CurrentActor }>()(
  "Pourover/Onboarding/Session",
  { error: Schema.Union([Unauthorized, AuthenticationUnavailable, ClientCommandIdRefused]) },
) {}
