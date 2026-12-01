import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { describe, expect, it } from "@effect/vitest";

import { flags } from "./flags.ts";
import { AuthSession, type AuthSessionService, AuthenticationUnavailable } from "./service/AuthSession.ts";

const sam = { userId: "u-sam", role: "client", status: "created" } as const;

const withCurrent = (current: AuthSessionService["current"]) =>
  Effect.provideService(flags, AuthSession, {
    current,
    signIn: () => Effect.die("unused"),
    signUp: () => Effect.die("unused"),
    sendMagicLink: () => Effect.die("unused"),
    signOut: Effect.die("unused"),
    signedInEmail: Effect.die("unused"),
    requestPasswordReset: () => Effect.die("unused"),
    resetPassword: () => Effect.die("unused"),
    changePassword: () => Effect.die("unused"),
  });

describe("application flags", () => {
  it.effect("carry the actor the session check found, none when signed out, and none when it fails", () =>
    Effect.gen(function* () {
      const signedIn = yield* withCurrent(Effect.succeedSome(sam));
      const signedOut = yield* withCurrent(Effect.succeedNone);
      const unavailable = yield* withCurrent(AuthenticationUnavailable.make({}).pipe(Effect.fail));

      expect([signedIn, signedOut, unavailable]).toStrictEqual([
        { maybeActor: Option.some(sam) },
        { maybeActor: Option.none() },
        { maybeActor: Option.none() },
      ]);
    }),
  );
});
