import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { Actor } from "@pourover/auth/Identity";

import { AuthSession } from "./service/AuthSession.ts";

export const Flags = Schema.Struct({
  maybeActor: Schema.Option(Actor),
});

export const flags = Effect.gen(function* () {
  const authSession = yield* AuthSession;

  const maybeActor = yield* authSession.current.pipe(
    Effect.catchTag("AuthenticationUnavailable", () =>
      Effect.logWarning("Session check failed; starting signed out").pipe(Effect.andThen(Effect.succeedNone)),
    ),
  );

  return Flags.make({ maybeActor });
});
