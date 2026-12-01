import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as Match from "effect/Match";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Tracer from "effect/Tracer";
import * as Pg from "pg";

export const secretCanary = "pg-secret-canary-55d1";

export type Answer = { readonly rows: ReadonlyArray<unknown> } | { readonly sqlstate: string };

export type Close = "succeeds" | "fails" | "hangs";

const refusal = (sqlstate: string | null) => {
  const error = new Pg.DatabaseError(`refused password=${secretCanary}`, 0, "error");

  error.code = sqlstate ?? undefined;

  return error;
};

export const scriptedPg = (
  answer: (text: string) => Answer,
  close: Close = "succeeds",
  connect?: { readonly sqlstate: string | null },
) => {
  const statements: globalThis.Array<string> = [];

  const client = Object.assign(new Pg.Client(), {
    connect: () => (connect === undefined ? Promise.resolve() : Promise.reject(refusal(connect.sqlstate))),
    end: () =>
      Match.value(close).pipe(
        Match.when("succeeds", () => Promise.resolve()),
        Match.when("fails", () => Promise.reject(new Error(`end failed ${secretCanary}`))),
        // oxlint-disable-next-line effecttsgo/new-promise -- fakes `pg.Client.end`, whose contract is a Promise; this one never settles, to model a close that hangs.
        Match.when("hangs", () => new Promise<void>(() => {})),
        Match.exhaustive,
      ),
    query: (query: string | { readonly text: string }) => {
      const text = Predicate.isString(query) ? query : query.text;
      const outcome = answer(text);

      statements.push(text);

      return "sqlstate" in outcome
        ? Promise.reject(refusal(outcome.sqlstate))
        : Promise.resolve({ rows: outcome.rows, rowCount: outcome.rows.length, command: "SELECT", fields: [] });
    },
  });

  return { client, statements };
};

export const recordingTracer = () => {
  const spans: globalThis.Array<Tracer.NativeSpan> = [];

  const tracer = Tracer.make({
    span(options) {
      const span = new Tracer.NativeSpan(options);

      spans.push(span);

      return span;
    },
  });

  return { spans, tracer };
};

const endedAs = (status: Tracer.SpanStatus) =>
  Predicate.isTagged(status, "Ended")
    ? Exit.match(status.exit, {
        onSuccess: () => "succeeded",
        onFailure: (cause) => ({ failed: Cause.squash(cause) }),
      })
    : "open";

export const spansNamed = (spans: ReadonlyArray<Tracer.NativeSpan>, wanted: string) =>
  Array.flatMap(spans, ({ name, attributes, status }) =>
    name === wanted ? [{ attributes: Record.fromEntries(attributes), ended: endedAs(status) }] : [],
  );
