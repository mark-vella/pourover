import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Pg from "pg";

import { type GrantSession, GrantSqlFailed, withConnected } from "@pourover/backend/auth/GrantSql";

import { sqlOutcome } from "./Probe.ts";

export class StatementObserved extends Schema.TaggedError<StatementObserved, { readonly brand: unique symbol }>()(
  "Rotation.StatementObserved",
  { step: Schema.String, outcome: Schema.String },
) {}

const observedOnly = (cause: Cause.Cause<StatementObserved | GrantSqlFailed>) => {
  const [only, ...others] = cause.reasons;

  return others.length === 0 &&
    only !== undefined &&
    Cause.isFailReason(only) &&
    Predicate.isTagged(only.error, "Rotation.StatementObserved")
    ? Option.some(only.error.outcome)
    : Option.none();
};

export const attemptRolledBack = (session: GrantSession, step: string, statement: SQL) =>
  session
    .transaction(
      session.rows(step, statement).pipe(
        Effect.as("ran"),
        Effect.catchTag("AuthRuntimeGrants.SqlFailed", (error) => Effect.succeed(sqlOutcome(error.sqlstate))),
        Effect.flatMap((outcome) => Effect.fail(StatementObserved.make({ step, outcome }))),
      ),
    )
    .pipe(
      Effect.catchCause((cause) =>
        Option.match(observedOnly(cause), {
          onSome: Effect.succeed,
          onNone: () => Effect.failCause(cause),
        }),
      ),
    );

// PlanetScale's pooled port refused `withSession`'s client with 08P01 and accepted it without the `statement_timeout`
// and `lock_timeout` startup parameters (measured). That those parameters cause the refusal is inferred.
const pooledClient = (connectionUrl: Redacted.Redacted) => () => {
  const url = new URL(Redacted.value(connectionUrl));

  url.searchParams.delete("sslmode");
  url.searchParams.delete("channel_binding");

  const client = new Pg.Client({
    connectionString: url.toString(),
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 15_000,
    query_timeout: 20_000,
  });

  client.on("error", () => undefined);

  return client;
};

const WrappedSqlState = Schema.Struct({ cause: Schema.Struct({ code: Schema.String }) });

const pooledFailure = (step: string) => (cause: unknown) =>
  GrantSqlFailed.make({
    step,
    phase: "query",
    sqlstate:
      cause instanceof Pg.DatabaseError
        ? (cause.code ?? null)
        : Option.getOrNull(
            Option.map(Schema.decodeUnknownOption(WrappedSqlState)(cause), ({ cause: inner }) => inner.code),
          ),
    errorClass: cause instanceof Error ? cause.name : "NonError",
  });

export const pooledSession = (client: Pg.Client): GrantSession => {
  const db = drizzle({ client });

  const rows = (step: string, statement: SQL) =>
    Effect.tryPromise({ try: () => db.execute(statement), catch: pooledFailure(step) }).pipe(
      Effect.map((result) => result.rows),
      Effect.withSpan("Rotation.pooledSql", { attributes: { step } }),
    );

  const transaction = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    rows("begin", sql`begin`).pipe(
      Effect.andThen(
        effect.pipe(
          Effect.onExit((exit) =>
            Exit.isSuccess(exit) ? rows("commit", sql`commit`) : rows("rollback", sql`rollback`),
          ),
        ),
      ),
    );

  return { rows, transaction };
};

export const withPooledSession = <A, E, R>(
  step: string,
  connectionUrl: Redacted.Redacted,
  use: (session: GrantSession) => Effect.Effect<A, E, R>,
) => withConnected(step, pooledClient(connectionUrl), (client) => use(pooledSession(client)));
