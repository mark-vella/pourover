import * as Duration from "effect/Duration";

/** How long an email verification link works. */
export const emailVerificationLinkLifetime = Duration.hours(1);

/** How long a reset link works. Its `verification` row goes at the retention sweep's first run after that. */
export const passwordResetLinkLifetime = Duration.minutes(30);
