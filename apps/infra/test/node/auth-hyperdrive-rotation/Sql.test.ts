import { sql } from "drizzle-orm";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Function from "effect/Function";
import * as Match from "effect/Match";
import * as Schema from "effect/Schema";
import * as Tracer from "effect/Tracer";

import { assert, describe, expect, it } from "@effect/vitest";

import { GrantSqlFailed } from "@pourover/backend/auth/GrantSql";

import * as Sql from "../../auth-hyperdrive-rotation/Sql.ts";
import * as ScriptedPg from "./ScriptedPg.ts";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const answering =
  (statement: ScriptedPg.Answer, rollback: ScriptedPg.Answer) =>
  (text: string): ScriptedPg.Answer =>
    Match.value(text).pipe(
      Match.when("rollback", () => rollback),
      Match.when("begin", () => ({ rows: [] })),
      Match.orElse(() => statement),
    );

const attempt = (statement: ScriptedPg.Answer, rollback: ScriptedPg.Answer) =>
  Effect.exit(
    Sql.attemptRolledBack(
      Sql.pooledSession(ScriptedPg.scriptedPg(answering(statement, rollback)).client),
      "unrelated select",
      sql`select count(*) from g2a_synthetic.unrelated where note = ${ScriptedPg.secretCanary}`,
    ),
  );

const rollbackFailed = GrantSqlFailed.make({
  step: "rollback",
  phase: "query",
  sqlstate: "08006",
  errorClass: "DrizzleQueryError",
});

describe("rotation fixture rolled-back statement", () => {
  it.effect("observes an allowed and a denied statement once their rollback succeeds", () =>
    Effect.gen(function* () {
      const allowed = yield* attempt({ rows: [{ count: "1" }] }, { rows: [] });
      const denied = yield* attempt({ sqlstate: "42501" }, { rows: [] });

      expect(allowed).toStrictEqual(Exit.succeed("ran"));
      expect(denied).toStrictEqual(Exit.succeed("42501"));
    }),
  );

  it.effect("fails an allowed statement whose rollback failed, keeping both outcomes", () =>
    Effect.gen(function* () {
      const settled = yield* attempt({ rows: [{ count: "1" }] }, { sqlstate: "08006" });

      assert(Exit.isFailure(settled));
      expect(
        Function.pipe(
          settled.cause.reasons,
          Array.filter(Cause.isFailReason),
          Array.map((reason) => reason.error),
        ),
      ).toStrictEqual([Sql.StatementObserved.make({ step: "unrelated select", outcome: "ran" }), rollbackFailed]);
    }),
  );

  it.effect("fails a denied statement whose rollback failed, keeping both outcomes", () =>
    Effect.gen(function* () {
      const settled = yield* attempt({ sqlstate: "42501" }, { sqlstate: "08006" });

      assert(Exit.isFailure(settled));
      expect(
        Function.pipe(
          settled.cause.reasons,
          Array.filter(Cause.isFailReason),
          Array.map((reason) => reason.error),
        ),
      ).toStrictEqual([Sql.StatementObserved.make({ step: "unrelated select", outcome: "42501" }), rollbackFailed]);
    }),
  );

  it.effect("traces each pooled query and rollback by its step, without SQL or secret values", () =>
    Effect.gen(function* () {
      const { spans, tracer } = ScriptedPg.recordingTracer();

      yield* attempt({ sqlstate: "42501" }, { sqlstate: "08006" }).pipe(Effect.provideService(Tracer.Tracer, tracer));

      const traced = ScriptedPg.spansNamed(spans, "Rotation.pooledSql");
      const serialized = yield* encodeJson(traced);

      expect(Array.map(traced, (span) => span.attributes)).toStrictEqual([
        { step: "begin" },
        { step: "unrelated select" },
        { step: "rollback" },
      ]);
      expect(Array.map(traced, (span) => span.ended)).toStrictEqual([
        "succeeded",
        {
          failed: GrantSqlFailed.make({
            step: "unrelated select",
            phase: "query",
            sqlstate: "42501",
            errorClass: "DrizzleQueryError",
          }),
        },
        { failed: rollbackFailed },
      ]);
      expect(serialized).not.toContain(ScriptedPg.secretCanary);
      expect(serialized).not.toContain("g2a_synthetic");
    }),
  );
});
