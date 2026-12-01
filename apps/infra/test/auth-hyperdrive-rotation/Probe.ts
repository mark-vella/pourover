import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Pg from "pg";

import { withConnected } from "@pourover/backend/auth/GrantSql";

export const CAPABILITY = "G2A_CAPABILITY";

export const syntheticSchema = "g2a_synthetic";

export const RunId = Schema.String.check(Schema.isPattern(/^[a-z0-9-]{1,40}$/u)).pipe(Schema.brand("RotationRunId"));

export type RunId = typeof RunId.Type;

const SqlState = Schema.String.check(Schema.isPattern(/^[A-Z0-9]{5}$/u)).pipe(Schema.brand("RotationSqlState"));

export const sqlOutcome = (sqlstate: string | null | undefined) =>
  Option.getOrElse(Schema.decodeUnknownOption(SqlState)(sqlstate), () => "no-sqlstate" as const);

class ProbeQueryFailed extends Schema.TaggedError<ProbeQueryFailed, { readonly brand: unique symbol }>()(
  "Rotation.ProbeQueryFailed",
  { step: Schema.String, sqlstate: Schema.NullOr(Schema.String), errorClass: Schema.String },
) {}

class ProbeRowMalformed extends Schema.TaggedError<ProbeRowMalformed, { readonly brand: unique symbol }>()(
  "Rotation.ProbeRowMalformed",
  { step: Schema.String, sqlstate: Schema.Null },
) {}

const failedAs = (step: string) => (cause: unknown) =>
  ProbeQueryFailed.make({
    step,
    sqlstate: cause instanceof Pg.DatabaseError ? (cause.code ?? null) : null,
    errorClass: cause instanceof Error ? cause.name : "NonError",
  });

const query = (client: Pg.Client, step: string, text: string, values: ReadonlyArray<string> = []) =>
  Effect.tryPromise({ try: () => client.query(text, [...values]), catch: failedAs(step) }).pipe(
    Effect.map((result) => result.rows),
    Effect.withSpan("Rotation.probeSql", { attributes: { step } }),
  );

const rowsAs =
  <S extends Schema.Top>(step: string, schema: S) =>
  (rows: ReadonlyArray<unknown>): Effect.Effect<S["Type"], ProbeRowMalformed, S["DecodingServices"]> =>
    Schema.decodeEffect(schema)(rows).pipe(Effect.mapError(() => ProbeRowMalformed.make({ step, sqlstate: null })));

type Outcome = "ran" | ReturnType<typeof sqlOutcome>;

export const resultBody = <A, E>(result: Result.Result<A, E>) =>
  Result.isSuccess(result) ? { ok: result.success } : { failed: result.failure };

const attemptRolledBack = Effect.fnUntraced(function* (client: Pg.Client, step: string, text: string) {
  yield* query(client, `${step}:begin`, "begin");

  const exit = yield* Effect.exit(query(client, step, text));

  yield* query(client, `${step}:rollback`, "rollback");

  return outcomeOf(exit);
});

const outcomeOf = (exit: Exit.Exit<unknown, ProbeQueryFailed>): Outcome =>
  Exit.isSuccess(exit)
    ? "ran"
    : Option.match(Exit.findErrorOption(exit), {
        onNone: () => "no-sqlstate" as const,
        onSome: (error) => sqlOutcome(error.sqlstate),
      });

const IdentityRow = Schema.Tuple([Schema.Struct({ current_user: Schema.String, session_user: Schema.String })]);

const ValueRow = Schema.Array(Schema.Struct({ value: Schema.String }));

const CountRow = Schema.Tuple([Schema.Struct({ count: Schema.String })]);

export type SqlProbe<R> = {
  readonly identity: Effect.Effect<{ readonly currentUser: string; readonly sessionUser: string }, ProbeFailure, R>;
  readonly protectedRead: Effect.Effect<Outcome, ProbeFailure, R>;
  readonly crud: (run: RunId) => Effect.Effect<CrudObservation, ProbeFailure, R>;
  readonly denied: Effect.Effect<DeniedObservation, ProbeFailure, R>;
};

type CrudObservation = {
  readonly inserted: ReadonlyArray<string>;
  readonly updated: ReadonlyArray<string>;
  readonly remaining: string;
};

type DeniedObservation = {
  readonly unrelatedSelect: Outcome;
  readonly unrelatedSequence: Outcome;
  readonly createTable: Outcome;
  readonly truncate: Outcome;
};

export const ProbeFailure = Schema.Struct({
  tag: Schema.String,
  step: Schema.String,
  sqlstate: Schema.NullOr(Schema.String),
});

type ProbeFailure = typeof ProbeFailure.Type;

export const probeClient = (connectionString: Redacted.Redacted) => () => {
  const client = new Pg.Client({ connectionString: Redacted.value(connectionString) });

  client.on("error", () => undefined);

  return client;
};

export const sqlProbeOver = <R>(clients: Effect.Effect<() => Pg.Client, never, R>): SqlProbe<R> => {
  const session = <A>(
    step: string,
    use: (client: Pg.Client) => Effect.Effect<A, ProbeQueryFailed | ProbeRowMalformed>,
  ) =>
    clients.pipe(
      Effect.flatMap((allocate) => withConnected(step, allocate, use)),
      Effect.mapError((error) =>
        ProbeFailure.make({ tag: error._tag, step: error.step, sqlstate: error.sqlstate ?? null }),
      ),
    );

  const identity = session("identity", (client) =>
    query(client, "identity", "select current_user, session_user").pipe(
      Effect.flatMap(rowsAs("identity", IdentityRow)),
      Effect.map(([row]) => ({ currentUser: row.current_user, sessionUser: row.session_user })),
    ),
  );

  const protectedRead = session("protected", (client) =>
    attemptRolledBack(client, "protected", 'select count(*) from public."verification"'),
  );

  const crud = (run: RunId) =>
    session("crud", (client) =>
      Effect.gen(function* () {
        const id = `g2a-${run}`;

        yield* query(
          client,
          "crud:insert",
          `insert into public."verification" (id, identifier, value, "expiresAt")
           values ($1, $1, 'inserted', now() + interval '1 hour')`,
          [id],
        );

        const inserted = yield* query(client, "crud:read", 'select value from public."verification" where id = $1', [
          id,
        ]).pipe(Effect.flatMap(rowsAs("crud:read", ValueRow)));

        yield* query(client, "crud:update", `update public."verification" set value = 'updated' where id = $1`, [id]);

        const updated = yield* query(client, "crud:reread", 'select value from public."verification" where id = $1', [
          id,
        ]).pipe(Effect.flatMap(rowsAs("crud:reread", ValueRow)));

        yield* query(client, "crud:delete", 'delete from public."verification" where id = $1', [id]);

        const [remaining] = yield* query(
          client,
          "crud:count",
          'select count(*)::text as count from public."verification" where id = $1',
          [id],
        ).pipe(Effect.flatMap(rowsAs("crud:count", CountRow)));

        return {
          inserted: Array.map(inserted, ({ value }) => value),
          updated: Array.map(updated, ({ value }) => value),
          remaining: remaining.count,
        } satisfies CrudObservation;
      }),
    );

  const denied = session("denied", (client) =>
    Effect.all(
      {
        unrelatedSelect: attemptRolledBack(
          client,
          "unrelated-select",
          `select count(*) from ${syntheticSchema}.unrelated`,
        ),
        unrelatedSequence: attemptRolledBack(
          client,
          "unrelated-sequence",
          `select nextval('${syntheticSchema}.unrelated_seq')`,
        ),
        createTable: attemptRolledBack(client, "create-table", "create table public.g2a_probe (id int)"),
        truncate: attemptRolledBack(client, "truncate", 'truncate public."verification"'),
      },
      { concurrency: 1 },
    ),
  );

  return { identity, protectedRead, crud, denied };
};
