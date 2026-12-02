import { DrizzleQueryError } from "drizzle-orm";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import { DatabaseError } from "pg";

import type { BetterAuthApiError } from "@alchemy.run/better-auth";

import { logRedactedCause } from "@pourover/auth/AuthLogger";
import {
  BackofficeForbidden,
  type BackofficeIdentity,
  BackofficeUnauthorized,
  type BackofficeUnavailable,
  EmployeeAccount,
  EmployeeAlreadyExists,
  EmployeeCreationUnavailable,
  EmployeeInputInvalid,
} from "@pourover/auth/BackofficeRpcs";

import { sessionQueryFor } from "../../auth/Session.ts";
import type { BackofficeCredentials } from "../BackofficeCredentials.ts";
import type { BackofficeOperation } from "./BackofficeAdmission.ts";

export type EmployeeAuth<R> = {
  readonly api: {
    readonly createUser: (input: {
      readonly body: { readonly name: string; readonly email: string };
      readonly headers: Headers;
    }) => Effect.Effect<unknown, BetterAuthApiError, R>;
  };
  readonly auth: Effect.Effect<
    {
      readonly $context: PromiseLike<{
        readonly internalAdapter: { readonly findUserByEmail: (email: string) => Promise<object | null> };
      }>;
    },
    never,
    R
  >;
};

export type AdmitBackofficeOwner<R> = (
  operation: BackofficeOperation,
  credentials: BackofficeCredentials,
) => Effect.Effect<BackofficeIdentity, BackofficeUnauthorized | BackofficeForbidden | BackofficeUnavailable, R>;

export type EmployeeAccountRequest = BackofficeCredentials & { readonly name: string; readonly email: string };

const decodeCreatedUser = Schema.decodeUnknownEffect(
  Schema.Struct({
    user: Schema.Struct({
      id: EmployeeAccount.fields.userId,
      name: EmployeeAccount.fields.name,
      email: EmployeeAccount.fields.email,
      role: EmployeeAccount.fields.role,
      emailVerified: EmployeeAccount.fields.emailVerified,
      status: EmployeeAccount.fields.status,
    }),
  }),
);

const decodeFoundUser = Schema.decodeUnknownEffect(
  Schema.Struct({ user: Schema.Struct({ id: Schema.NonEmptyString }) }),
);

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

const reportCreationFailure = Effect.fnUntraced(function* ({ stage, cause }: EmployeeCreationStageFailed) {
  yield* Effect.annotateCurrentSpan({ "auth.operation": "CreateEmployeeAccount", "auth.failure.stage": stage });
  yield* logRedactedCause("Employee account creation failed", cause).pipe(
    Effect.annotateLogs({ operation: "CreateEmployeeAccount", stage }),
  );

  return yield* EmployeeCreationUnavailable.make({});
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

const ConnectionRefused = Schema.Struct({ code: Schema.Literal("ECONNREFUSED") });

type DefectKind = "email-taken" | "outage" | "defect";

/**
 * drizzle-orm 1.0.0-rc.5-ab785fc throws a failed query as a `DrizzleQueryError` around the driver's error
 * (`drizzle-orm/pg-core/async/session.js:41`, `:70`), and Alchemy beta.87's API proxy turns any throw that is not an
 * `APIError` into a defect (`@alchemy.run/better-auth/src/ApiProxy.ts:50-62`).
 */
const classifyDefect = (cause: unknown): DefectKind => {
  if (!(cause instanceof DrizzleQueryError)) {
    return "defect";
  }

  const { cause: databaseCause } = cause;

  if (!(databaseCause instanceof DatabaseError)) {
    return Schema.is(ConnectionRefused)(databaseCause) ? "outage" : "defect";
  }

  if (isEmailTaken(databaseCause)) {
    return "email-taken";
  }

  const { code } = databaseCause;
  const sqlClass = code === undefined ? undefined : String.slice(0, 2)(code);

  return code === sqlState.insufficientPrivilege || Array.contains(outageClasses, sqlClass) ? "outage" : "defect";
};

const lookupFailed = (failure: EmployeeCreationStageFailed) =>
  classifyDefect(failure.cause) === "outage" ? Effect.fail(failure) : reportCreationDefect(failure.cause);

const existingAccount = Effect.fnUntraced(function* <R>(auth: EmployeeAuth<R>["auth"], email: string) {
  const instance = yield* auth;

  const context = yield* Effect.tryPromise({
    try: () => instance.$context,
    catch: (cause) => EmployeeCreationStageFailed.make({ stage: "lookup", cause }),
  }).pipe(Effect.catch(lookupFailed));

  const found = yield* Effect.tryPromise({
    try: () => context.internalAdapter.findUserByEmail(email),
    catch: (cause) => EmployeeCreationStageFailed.make({ stage: "lookup", cause }),
  }).pipe(Effect.catch(lookupFailed));

  if (found === null) {
    return yield* EmployeeCreationStageFailed.make({ stage: "lookup", cause: "no account holds the taken email" });
  }

  const { user } = yield* decodeFoundUser(found).pipe(Effect.catch(reportCreationDefect));

  return yield* EmployeeAlreadyExists.make({ userId: user.id });
});

/**
 * The 400 codes Better Auth 1.7.10's `/admin/create-user` gives a name and email it will not store
 * (`better-auth/dist/plugins/admin/routes.mjs:193`).
 */
const inputRefusals = ["INVALID_EMAIL"];

const refuseCreation = (
  error: BetterAuthApiError,
): Effect.Effect<
  never,
  BackofficeUnauthorized | BackofficeForbidden | EmployeeInputInvalid | EmployeeCreationStageFailed
> => {
  if (error.statusCode === 401) {
    return Effect.fail(BackofficeUnauthorized.make({}));
  }

  if (error.statusCode === 403) {
    return Effect.fail(BackofficeForbidden.make({}));
  }

  if (error.statusCode === 400) {
    return Array.contains(inputRefusals, error.body?.code ?? "")
      ? Effect.fail(EmployeeInputInvalid.make({}))
      : reportCreationDefect(error);
  }

  return Effect.fail(EmployeeCreationStageFailed.make({ stage: "create", cause: error }));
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
    { accessAssertion, cookie, name, email }: EmployeeAccountRequest,
  ) {
    yield* admit("CreateEmployeeAccount", { accessAssertion, cookie });

    const cookieHeader = Redacted.value(cookie);

    const { headers } = yield* sessionQueryFor(cookieHeader).pipe(
      Effect.mapError(() => BackofficeUnauthorized.make({})),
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

    const { user } = yield* decodeCreatedUser(created).pipe(Effect.catch((cause) => reportCreationDefect(cause)));

    return {
      userId: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      emailVerified: user.emailVerified,
      status: user.status,
    } satisfies EmployeeAccount;
  },
  Effect.catchTag("EmployeeCreationStageFailed", reportCreationFailure),
);
