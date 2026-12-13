import { DrizzleQueryError } from "drizzle-orm";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import { DatabaseError } from "pg";

import type { BetterAuthApiError } from "@alchemy.run/better-auth";

import { logRedactedCause } from "@pourover/auth/AuthLogger";
import * as BackofficeRpcs from "@pourover/auth/BackofficeRpcs";

import { sessionQueryFor } from "../../auth/Session.ts";
import type { BackofficeCredentials } from "../BackofficeCredentials.ts";
import type { BackofficeOperation } from "./BackofficeAdmission.ts";

type BetterAuthLookup<R> = Effect.Effect<
  {
    readonly $context: PromiseLike<{
      readonly internalAdapter: { readonly findUserByEmail: (email: string) => Promise<object | null> };
    }>;
  },
  never,
  R
>;

/** Better Auth surface used to create employee accounts and look up existing users by email. */
export type EmployeeAuth<R> = {
  readonly api: {
    readonly createUser: (input: {
      readonly body: { readonly name: string; readonly email: string };
      readonly headers: Headers;
    }) => Effect.Effect<unknown, BetterAuthApiError, R>;
  };
  readonly auth: BetterAuthLookup<R>;
};

/** Function that admits a backoffice owner before an employee-account operation runs. */
export type AdmitBackofficeOwner<R> = (
  operation: BackofficeOperation,
  credentials: BackofficeCredentials,
) => Effect.Effect<
  BackofficeRpcs.BackofficeIdentity,
  BackofficeRpcs.BackofficeUnauthorized | BackofficeRpcs.BackofficeForbidden | BackofficeRpcs.BackofficeUnavailable,
  R
>;

/** Input payload for creating a passwordless employee account under backoffice owner credentials. */
export type EmployeeAccountRequest = BackofficeCredentials & { readonly name: string; readonly email: string };

class EmployeeCreationStageFailed extends Schema.TaggedError<
  EmployeeCreationStageFailed,
  { readonly brand: unique symbol }
>()("EmployeeCreationStageFailed", {
  stage: Schema.Literals(["create", "lookup"]),
  cause: Schema.Unknown,
}) {}

class EmailTaken extends Schema.TaggedError<EmailTaken, { readonly brand: unique symbol }>()("EmailTaken", {}) {}

class EmployeeCreationDefect extends Schema.TaggedError<EmployeeCreationDefect, { readonly brand: unique symbol }>()(
  "EmployeeCreationDefect",
  {},
) {}

const reportCreationFailure = Effect.fnUntraced(function* (failure: EmployeeCreationStageFailed) {
  yield* Effect.annotateCurrentSpan({
    "auth.operation": "CreateEmployeeAccount",
    "auth.failure.stage": failure.stage,
  });
  yield* logRedactedCause("Employee account creation failed", failure.cause).pipe(
    Effect.annotateLogs({ operation: "CreateEmployeeAccount", stage: failure.stage }),
  );

  return yield* BackofficeRpcs.EmployeeCreationUnavailable.make({});
});

const reportCreationDefect = Effect.fnUntraced(function* (cause: unknown) {
  yield* Effect.annotateCurrentSpan({ "auth.operation": "CreateEmployeeAccount", "auth.failure.stage": "defect" });
  yield* logRedactedCause("Employee account creation failed", cause).pipe(
    Effect.annotateLogs({ operation: "CreateEmployeeAccount", stage: "defect" }),
  );

  return yield* Effect.die(EmployeeCreationDefect.make({}));
});

const sqlState = {
  connectionException: "08",
  insufficientResources: "53",
  operatorIntervention: "57",
  transactionRollback: "40",
  insufficientPrivilege: "42501",
  uniqueViolation: "23505",
};

/**
 * Checks whether a Postgres error is a unique-email collision on `public.user`.
 *
 * **Details**
 *
 * Postgres names the constraint of `"email" text NOT NULL UNIQUE`
 * (`packages/db/migrations/20261022071851_migration/migration.sql:34`) `user_email_key`. Better Auth 1.7.10 reads the
 * email and then inserts with no lock between (`better-auth/dist/plugins/admin/routes.mjs:195-196`), so two creations
 * that both pass its read meet here.
 */
const isEmailTaken = (error: DatabaseError) =>
  error.code === sqlState.uniqueViolation &&
  error.schema === "public" &&
  error.table === "user" &&
  error.constraint === "user_email_key";

const outageClasses = [
  sqlState.connectionException,
  sqlState.insufficientResources,
  sqlState.operatorIntervention,
  sqlState.transactionRollback,
];

type DefectKind = "email-taken" | "outage" | "defect";

/**
 * Classifies an unexpected database or Better Auth defect as an email collision, an outage, or an unrecoverable defect.
 *
 * **Details**
 *
 * drizzle-orm 1.0.0-rc.5-ab785fc throws a failed query as a `DrizzleQueryError` around the driver's error
 * (`drizzle-orm/pg-core/async/session.js:41`, `:70`), and Alchemy beta.87's API proxy turns any throw that is not an
 * `APIError` into a defect (`@alchemy.run/better-auth/src/ApiProxy.ts:50-62`).
 */
const classifyDefect = (cause: unknown): DefectKind => {
  if (!(cause instanceof DrizzleQueryError)) {
    return "defect";
  }

  if (!(cause.cause instanceof DatabaseError)) {
    return Function.pipe(cause.cause, Schema.is(Schema.Struct({ code: Schema.Literal("ECONNREFUSED") })))
      ? "outage"
      : "defect";
  }

  if (isEmailTaken(cause.cause)) {
    return "email-taken";
  }

  const { code } = cause.cause;

  if (code === undefined) {
    return "defect";
  }

  const sqlClass = Function.pipe(code, String.slice(0, 2));

  return code === sqlState.insufficientPrivilege || Array.contains(outageClasses, sqlClass) ? "outage" : "defect";
};

const lookupFailed = (failure: EmployeeCreationStageFailed) =>
  classifyDefect(failure.cause) === "outage" ? failure : reportCreationDefect(failure.cause);

const existingAccount = Effect.fnUntraced(function* <R>(auth: BetterAuthLookup<R>, email: string) {
  const instance = yield* auth;

  const context = yield* Effect.tryPromise({
    try: () => instance.$context,
    catch: (cause) => EmployeeCreationStageFailed.make({ stage: "lookup", cause }),
  }).pipe(Effect.catch(lookupFailed));

  const found = yield* Effect.tryPromise({
    try: () => context.internalAdapter.findUserByEmail(email),
    catch: (cause) => EmployeeCreationStageFailed.make({ stage: "lookup", cause }),
  }).pipe(
    Effect.catch(lookupFailed),
    Effect.filterOrFail(Predicate.isNotNull, () =>
      EmployeeCreationStageFailed.make({ stage: "lookup", cause: "no account holds the taken email" }),
    ),
  );

  const { user } = yield* Function.pipe(
    found,
    Schema.decodeUnknownEffect(Schema.Struct({ user: Schema.Struct({ id: Schema.NonEmptyString }) })),
    Effect.catch(reportCreationDefect),
  );

  return yield* BackofficeRpcs.EmployeeAlreadyExists.make({ userId: user.id });
});

/**
 * Better Auth 1.7.10 400 error codes returned by `/admin/create-user` for rejected name or email input
 * (`better-auth/dist/plugins/admin/routes.mjs:193`).
 */
const inputRefusals = ["INVALID_EMAIL"];

const refuseCreation = (
  error: BetterAuthApiError,
): Effect.Effect<
  never,
  | BackofficeRpcs.BackofficeUnauthorized
  | BackofficeRpcs.BackofficeForbidden
  | BackofficeRpcs.EmployeeInputInvalid
  | EmployeeCreationStageFailed
> => {
  if (error.statusCode === 401) {
    return BackofficeRpcs.BackofficeUnauthorized.make({});
  }

  if (error.statusCode === 403) {
    return BackofficeRpcs.BackofficeForbidden.make({});
  }

  if (error.statusCode === 400) {
    return Array.contains(inputRefusals, error.body?.code ?? "")
      ? BackofficeRpcs.EmployeeInputInvalid.make({})
      : reportCreationDefect(error);
  }

  return EmployeeCreationStageFailed.make({ stage: "create", cause: error });
};

/**
 * Admits the owner afresh, then creates a passwordless client identity through Better Auth's `createUser` with the
 * owner's cookie, so the endpoint repeats its own `user:create` check. Only the name and email reach it. An email
 * that is already taken, before or during this call, is `EmployeeAlreadyExists` with the existing account's id.
 */
export const createEmployeeAccount = Effect.fn("createEmployeeAccount")(
  function* <R, RAdmit>(
    betterAuth: EmployeeAuth<R>,
    admit: AdmitBackofficeOwner<RAdmit>,
    request: EmployeeAccountRequest,
  ) {
    const { accessAssertion, cookie, name, email } = request;

    yield* admit("CreateEmployeeAccount", { accessAssertion, cookie });

    const cookieHeader = Redacted.value(cookie);

    const { headers } = yield* sessionQueryFor(cookieHeader).pipe(
      Effect.mapError(() => BackofficeRpcs.BackofficeUnauthorized.make({})),
    );

    const taken = existingAccount(betterAuth.auth, email);

    const created = yield* betterAuth.api.createUser({ body: { name, email }, headers }).pipe(
      Effect.catchDefect(
        Effect.fnUntraced(function* (cause: unknown) {
          const kind = classifyDefect(cause);

          if (kind === "email-taken") {
            return yield* EmailTaken.make({});
          }

          if (kind === "outage") {
            return yield* EmployeeCreationStageFailed.make({ stage: "create", cause });
          }

          return yield* reportCreationDefect(cause);
        }),
      ),
      Effect.catchTags({
        EmailTaken: () => taken,
        BetterAuthApiError: (error) =>
          error.body?.code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" ? taken : refuseCreation(error),
      }),
    );

    return yield* Function.pipe(
      created,
      Schema.decodeUnknownEffect(
        Schema.Struct({
          user: Schema.Struct({
            id: BackofficeRpcs.EmployeeAccount.fields.userId,
            name: BackofficeRpcs.EmployeeAccount.fields.name,
            email: BackofficeRpcs.EmployeeAccount.fields.email,
            role: BackofficeRpcs.EmployeeAccount.fields.role,
            emailVerified: BackofficeRpcs.EmployeeAccount.fields.emailVerified,
            status: BackofficeRpcs.EmployeeAccount.fields.status,
          }),
        }),
      ),
      Effect.catch(reportCreationDefect),
      Effect.map((decoded): BackofficeRpcs.EmployeeAccount => ({
        userId: decoded.user.id,
        name: decoded.user.name,
        email: decoded.user.email,
        role: decoded.user.role,
        emailVerified: decoded.user.emailVerified,
        status: decoded.user.status,
      })),
    );
  },
  Effect.catchTag("EmployeeCreationStageFailed", reportCreationFailure),
);
