import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import { CurrentActor } from "../CurrentActor.context.ts";
import { ReauthenticationRequired } from "./ReauthenticationRequired.rejection.ts";

/** How recently a client must have signed in to delete their own account. The owner decided it on 2026-11-10 (D5). */
const reauthenticationWindow = Duration.minutes(10);

/** Fails closed: a session without a recorded sign-in, such as an impersonated one, is never recent. */
export const recentSignIn = (now: DateTime.Utc) =>
  Effect.flatMap(Effect.service(CurrentActor), ({ sessionStartedAt }) =>
    sessionStartedAt !== undefined &&
    DateTime.isLessThanOrEqualTo(now, DateTime.addDuration(sessionStartedAt, reauthenticationWindow))
      ? Effect.void
      : Effect.fail(ReauthenticationRequired.make({})),
  );
