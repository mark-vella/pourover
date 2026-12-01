import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { ActorLookup } from "../../src/auth/ActorLookup.ts";

/**
 * An `ActorLookup` with no auth Worker behind it: a `cookie` header that starts with `session=` names, by everything
 * after it, a `client` with status `created`, and any other header has no session. Tests and local workerd fixtures
 * that host the onboarding model use it to name their client by the cookie they send.
 */
export const CookieActorLookup = Layer.succeed(ActorLookup, {
  getActor: ({ cookie }) =>
    Effect.succeed(
      Option.match(Option.fromNullishOr(/^session=(.+)$/u.exec(cookie)?.[1]), {
        onNone: () => null,
        onSome: (userId) => ({ userId, role: "client", status: "created" }) as const,
      }),
    ),
});
