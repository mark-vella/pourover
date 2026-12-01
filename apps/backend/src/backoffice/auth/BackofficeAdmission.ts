import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import type { BetterAuthApiError } from "@alchemy.run/better-auth";

import {
  BackofficeForbidden,
  type BackofficeIdentity,
  BackofficeUnauthorized,
  BackofficeUnavailable,
  normalizeEmail,
} from "@pourover/auth/BackofficeRpcs";

import type { AccessAssertionService } from "../../access/AccessAssertion.ts";
import type { BackofficeAccess } from "../../access/BackofficeAccess.ts";
import { type SessionQuery, sessionQueryFor } from "../../auth/Session.ts";
import type { BackofficeCredentials } from "../BackofficeCredentials.ts";

export type GetFullSession<R> = (query: SessionQuery) => Effect.Effect<unknown, BetterAuthApiError, R>;

const decodeSession = Schema.decodeUnknownEffect(
  Schema.Struct({
    user: Schema.Struct({
      id: Schema.NonEmptyString,
      email: Schema.String,
      emailVerified: Schema.Boolean,
      role: Schema.NullishOr(Schema.String),
      banned: Schema.NullishOr(Schema.Boolean),
    }),
    session: Schema.Struct({
      expiresAt: Schema.Date,
      impersonatedBy: Schema.NullishOr(Schema.String),
    }),
  }),
);

export type BackofficeOperation = "GetBackofficeIdentity" | "CreateEmployeeAccount";

type Refusal = "unconfigured" | "assertion" | "keys" | "owner" | "cookie" | "session" | "lookup" | "account";

const refuse = Effect.fnUntraced(function* <E>(operation: BackofficeOperation, reason: Refusal, error: E) {
  yield* Effect.annotateCurrentSpan({ "auth.operation": operation, "auth.refusal": reason });
  yield* Effect.logWarning("Backoffice admission refused").pipe(Effect.annotateLogs({ operation, reason }));

  return yield* Effect.fail(error);
});

/**
 * Admits only the configured owner: a signed Access assertion for the owner's email, and a current, unimpersonated
 * session of the owner's verified, unbanned superadmin account, read fresh from the session store on every call.
 * Both are bearer credentials, so this proves who holds them, not which Worker sent them.
 */
export const admitBackofficeOwner = Effect.fn("admitBackofficeOwner")(function* <R>(
  verifier: AccessAssertionService,
  access: Option.Option<BackofficeAccess>,
  getSession: GetFullSession<R>,
  operation: BackofficeOperation,
  { accessAssertion, cookie }: BackofficeCredentials,
) {
  if (Option.isNone(access)) {
    return yield* refuse(operation, "unconfigured", BackofficeUnavailable.make({}));
  }

  const { ownerEmail, application } = access.value;

  const signed = yield* verifier.verify({ application, assertion: accessAssertion }).pipe(
    Effect.catchTags({
      AccessAssertionInvalid: () => refuse(operation, "assertion", BackofficeUnauthorized.make({})),
      AccessKeysUnavailable: () => refuse(operation, "keys", BackofficeUnavailable.make({})),
    }),
  );

  if (signed.email !== ownerEmail) {
    return yield* refuse(operation, "owner", BackofficeForbidden.make({}));
  }

  const cookieHeader = Redacted.value(cookie);

  const query = yield* sessionQueryFor(cookieHeader).pipe(
    Effect.catchTag("CookieHeaderInvalid", () => refuse(operation, "cookie", BackofficeUnauthorized.make({}))),
  );

  const found = yield* getSession(query).pipe(
    Effect.catch((error) =>
      error.statusCode === 401 ? Effect.succeed(null) : refuse(operation, "lookup", BackofficeUnavailable.make({})),
    ),
  );

  if (found === null) {
    return yield* refuse(operation, "session", BackofficeUnauthorized.make({}));
  }

  const { user, session } = yield* decodeSession(found).pipe(
    Effect.catch(() => refuse(operation, "lookup", BackofficeUnavailable.make({}))),
  );

  const now = yield* DateTime.now;

  if (session.expiresAt.getTime() <= DateTime.toEpochMillis(now)) {
    return yield* refuse(operation, "session", BackofficeUnauthorized.make({}));
  }

  const isOwnerAccount =
    user.role === "superadmin" &&
    user.emailVerified &&
    user.banned !== true &&
    (session.impersonatedBy === null || session.impersonatedBy === undefined) &&
    normalizeEmail(user.email) === ownerEmail;

  if (!isOwnerAccount) {
    return yield* refuse(operation, "account", BackofficeForbidden.make({}));
  }

  return { userId: user.id, email: ownerEmail } satisfies BackofficeIdentity;
});
