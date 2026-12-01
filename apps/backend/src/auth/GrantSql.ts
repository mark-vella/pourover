import { type SQL, sql } from "drizzle-orm";
import { type NodePgDatabase, drizzle } from "drizzle-orm/node-postgres";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Pg from "pg";

export class GrantSqlFailed extends Schema.TaggedError<GrantSqlFailed, { readonly brand: unique symbol }>()(
  "AuthRuntimeGrants.SqlFailed",
  {
    step: Schema.String,
    phase: Schema.Literals(["connect", "query", "close"]),
    sqlstate: Schema.NullOr(Schema.String),
    errorClass: Schema.String,
  },
) {}

export type GrantSession = {
  readonly rows: (step: string, statement: SQL) => Effect.Effect<ReadonlyArray<unknown>, GrantSqlFailed>;
  // COMMIT on success, ROLLBACK otherwise. A failed ROLLBACK joins the body's own failure in the cause.
  readonly transaction: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E | GrantSqlFailed, R>;
};

const SqlState = Schema.Struct({ code: Schema.String });

const failedAs = (step: string, phase: GrantSqlFailed["phase"]) => (cause: unknown) =>
  GrantSqlFailed.make({
    step,
    phase,
    sqlstate:
      cause instanceof Pg.DatabaseError
        ? (cause.code ?? null)
        : Option.getOrNull(
            Option.map(
              Schema.decodeUnknownOption(Schema.Struct({ cause: SqlState }))(cause),
              (wrapped) => wrapped.cause.code,
            ),
          ),
    errorClass: cause instanceof Error ? cause.name : "NonError",
  });

const clientConfig = (connectionUrl: Redacted.Redacted): Pg.ClientConfig => {
  const url = new URL(Redacted.value(connectionUrl));
  const ssl = url.searchParams.get("sslmode") !== "disable";

  url.searchParams.delete("sslmode");
  url.searchParams.delete("channel_binding");

  return {
    connectionString: url.toString(),
    ssl: ssl ? { rejectUnauthorized: true } : false,
    connectionTimeoutMillis: 15_000,
    query_timeout: 20_000,
    statement_timeout: 15_000,
    lock_timeout: 5_000,
  };
};

const deadline = "25 seconds";

const pastDeadline = (step: string, phase: GrantSqlFailed["phase"]) =>
  GrantSqlFailed.make({ step, phase, sqlstate: null, errorClass: "Deadline" });

const withinDeadline =
  (step: string, phase: GrantSqlFailed["phase"]) =>
  <A>(effect: Effect.Effect<A, GrantSqlFailed>) =>
    effect.pipe(Effect.timeoutOrElse({ duration: deadline, orElse: () => Effect.fail(pastDeadline(step, phase)) }));

const sessionOver = (db: NodePgDatabase): GrantSession => {
  const execute = (step: string, statement: SQL) =>
    Effect.tryPromise({ try: () => db.execute(statement), catch: failedAs(step, "query") }).pipe(
      withinDeadline(step, "query"),
      Effect.withSpan("AuthRuntimeGrants.sql", { attributes: { step } }),
    );

  const rows = (step: string, statement: SQL) => execute(step, statement).pipe(Effect.map((result) => result.rows));

  const transaction = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    execute("begin", sql`begin`).pipe(
      Effect.andThen(
        effect.pipe(
          Effect.onExit((exit) =>
            Exit.isSuccess(exit) ? execute("commit", sql`commit`) : execute("rollback", sql`rollback`),
          ),
        ),
      ),
    );

  return { rows, transaction };
};

export type Connectable = { readonly connect: () => Promise<object | void>; readonly end: () => Promise<void> };

// `allocate` must open nothing. Every allocated client reaches the one checked close, whether connect succeeds,
// fails, passes its deadline or is interrupted, and a connect that settles after an interruption never reaches `use`.
// A close that fails or does not settle within its deadline fails the session beside `use`'s own outcome; a
// timed-out close is reported, not confirmed.
export const withConnected = <C extends Connectable, A, E, R>(
  step: string,
  allocate: () => C,
  use: (client: C) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | GrantSqlFailed, R> =>
  Effect.acquireUseRelease(
    Effect.try({ try: allocate, catch: failedAs(step, "connect") }),
    (client) =>
      Effect.tryPromise({ try: () => client.connect(), catch: failedAs(step, "connect") }).pipe(
        withinDeadline(step, "connect"),
        Effect.flatMap(() => use(client)),
      ),
    (client) =>
      Effect.tryPromise({ try: () => client.end(), catch: failedAs(step, "close") }).pipe(
        withinDeadline(step, "close"),
      ),
  );

const pgClient = (connectionUrl: Redacted.Redacted) => () => {
  const client = new Pg.Client(clientConfig(connectionUrl));

  // A connection error after connect surfaces on the next query; without a listener node-pg throws it.
  client.on("error", () => undefined);

  return client;
};

export const withSession = <A, E, R>(
  step: string,
  connectionUrl: Redacted.Redacted,
  use: (session: GrantSession) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | GrantSqlFailed, R> =>
  withConnected(step, pgClient(connectionUrl), (client) => use(sessionOver(drizzle({ client })))).pipe(
    Effect.withSpan("AuthRuntimeGrants.session", { attributes: { step } }),
  );
