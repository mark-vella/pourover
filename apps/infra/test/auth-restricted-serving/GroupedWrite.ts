import { betterAuth } from "better-auth";
import { eq } from "drizzle-orm";
import * as DrizzlePg from "drizzle-orm/node-postgres";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Pg from "pg";

import { Database } from "@alchemy.run/better-auth";

import { makeRedactingAuthLogger } from "@pourover/auth/AuthLogger";
import { authDatabase } from "@pourover/backend/auth/authDatabase";
import { relations, user } from "@pourover/db/schema";

const plantedMessage = "planted account failure";

class PlantedRejection extends Schema.TaggedError<PlantedRejection, { readonly brand: unique symbol }>()(
  "Serving.PlantedRejection",
  {},
) {}

class GroupedWriteFailed extends Schema.TaggedError<GroupedWriteFailed, { readonly brand: unique symbol }>()(
  "Serving.GroupedWriteFailed",
  { step: Schema.String, sqlstate: Schema.NullOr(Schema.String), errorClass: Schema.String },
) {}

// Drizzle wraps the driver's error in `DrizzleQueryError`, so the SQLSTATE is read from the error and its causes.
const sqlStateOf = (cause: unknown, depth: number): string | null =>
  cause instanceof Pg.DatabaseError
    ? (cause.code ?? null)
    : depth > 0 && Predicate.hasProperty(cause, "cause")
      ? sqlStateOf(cause.cause, depth - 1)
      : null;

// Only the step, the SQLSTATE and the error class, as `failedAs` in `../auth-hyperdrive-rotation/Probe.ts` keeps: an
// error's message carries the SQL and its parameters.
const failedAs = (step: string) => (cause: unknown) =>
  GroupedWriteFailed.make({
    step,
    sqlstate: sqlStateOf(cause, 3),
    errorClass: Predicate.isError(cause) ? cause.name : "NonError",
  });

const GroupedWriteFailure = Schema.Struct({
  tag: Schema.String,
  step: Schema.String,
  sqlstate: Schema.NullOr(Schema.String),
  errorClass: Schema.String,
});

const isPlanted = (cause: unknown) => Predicate.isError(cause) && cause.message === plantedMessage;

/**
 * Runs one of Better Auth's grouped writes, `createOAuthUser`, whose user and account inserts share one
 * `runWithTransaction` (`better-auth/dist/db/internal-adapter.mjs:121-139` at 1.7.10), through the auth Worker's own
 * `authDatabase`, with an account hook that rejects after the user insert. Then it counts the users holding `email`.
 * A rollback leaves none. A group run with no transaction leaves the user, whether the adapter has none or
 * AsyncLocalStorage failed to load, where `runWithTransaction` runs the steps as they come
 * (`@better-auth/core/dist/context/transaction.mjs:111-113`). The user row of `email` is deleted on every ending, and
 * the `ON DELETE CASCADE` from `account` takes any account row with it.
 */
export const groupedWriteRollback = Effect.fn("Serving.groupedWriteRollback")(function* (
  connectionString: Redacted.Redacted,
  email: string,
) {
  // The auth Worker's pool, one connection with a 5-second wait (`apps/backend/src/auth/worker.ts:46`).
  const pool = yield* Effect.acquireRelease(
    Effect.sync(
      () => new Pg.Pool({ connectionString: Redacted.value(connectionString), max: 1, connectionTimeoutMillis: 5_000 }),
    ),
    (opened) => Effect.promise(() => opened.end()),
  );

  const db = DrizzlePg.drizzle({ client: pool, relations });
  const built = yield* Effect.succeed(db).pipe(authDatabase, Layer.build);
  const database = yield* Context.get(built, Database).runtime;
  const logger = yield* makeRedactingAuthLogger;

  const auth = betterAuth({
    database,
    logger,
    secret: "serving-probe-synthetic-secret-c71e94a2d05b8f36",
    baseURL: "http://localhost",
    databaseHooks: {
      account: { create: { before: () => Promise.reject(new Error(plantedMessage)) } },
    },
  });

  const context = yield* Effect.promise(() => auth.$context);

  // A failed delete is logged and leaves the outcome as it was: a delete that fails after a rollback has no row to
  // remove, and one that fails after a stored row comes with `stored: 1`, which already fails the case.
  const removeProbeUser = Effect.tryPromise({
    try: () => db.delete(user).where(eq(user.email, email)),
    catch: failedAs("delete"),
  }).pipe(
    Effect.withSpan("Serving.groupedWrite.delete"),
    Effect.catchTag("Serving.GroupedWriteFailed", (error) =>
      Effect.logError("Grouped write probe cleanup failed", error),
    ),
  );

  return yield* Effect.gen(function* () {
    // Better Auth runs the account hook only once the user insert has returned, so the planted message shows it ran.
    const rejection = yield* Effect.tryPromise({
      try: () =>
        context.internalAdapter.createOAuthUser(
          { email, name: "Serving probe", emailVerified: false },
          { providerId: "credential", accountId: email },
        ),
      catch: (cause) => (isPlanted(cause) ? PlantedRejection.make({}) : failedAs("create")(cause)),
    }).pipe(
      Effect.as(null),
      Effect.catchTag("Serving.PlantedRejection", () => Effect.succeed(plantedMessage)),
      Effect.withSpan("Serving.groupedWrite.create"),
    );

    const stored = yield* Effect.tryPromise({
      try: () => db.select({ id: user.id }).from(user).where(eq(user.email, email)),
      catch: failedAs("count"),
    }).pipe(Effect.withSpan("Serving.groupedWrite.count"));

    return { rejection, stored: stored.length };
  }).pipe(
    Effect.ensuring(removeProbeUser),
    Effect.mapError((error) =>
      GroupedWriteFailure.make({
        tag: error._tag,
        step: error.step,
        sqlstate: error.sqlstate,
        errorClass: error.errorClass,
      }),
    ),
  );
}, Effect.scoped);
