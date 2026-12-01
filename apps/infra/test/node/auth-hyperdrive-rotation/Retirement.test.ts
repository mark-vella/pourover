import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Function from "effect/Function";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import { assert, describe, expect, it } from "@effect/vitest";

import { type GrantSession, GrantSqlFailed, withConnected } from "@pourover/backend/auth/GrantSql";

import { passGate, requireGate } from "../../auth-hyperdrive-rotation/Lifecycle.ts";
import {
  type AfterDelete,
  type FreshLogin,
  expectDeletedLogin,
  freshLogin,
  holdBoth,
  settleRetirement,
} from "../../auth-hyperdrive-rotation/Retirement.ts";
import { pooledSession } from "../../auth-hyperdrive-rotation/Sql.ts";
import { type Close, scriptedPg } from "./ScriptedPg.ts";

class RetireFailed extends Schema.TaggedError<RetireFailed, { readonly brand: unique symbol }>()(
  "Synthetic.RetireFailed",
  { step: Schema.String },
) {}

const held =
  (step: string, close: Close) =>
  <A, E, R>(use: (session: GrantSession) => Effect.Effect<A, E, R>) =>
    withConnected(
      step,
      () => scriptedPg(() => ({ rows: [] }), close).client,
      (client) => use(pooledSession(client)),
    );

const observation = { retired: true };

const gate6 = Effect.fnUntraced(function* (
  direct: Close,
  pooled: Close,
  retire: Effect.Effect<typeof observation, RetireFailed>,
) {
  const gates = yield* Ref.make(5);

  const gate = yield* Effect.exit(
    Effect.gen(function* () {
      const { held: settled, observed } = yield* holdBoth(
        held("held direct A", direct),
        held("held pooled A", pooled),
        () => retire,
      );

      yield* settleRetirement(settled, observed, (seen) => expect(seen).toStrictEqual(observation));
      yield* passGate(gates, 6);
    }),
  );

  const gate7 = yield* Effect.exit(requireGate(gates, 6));

  const passed = yield* Ref.get(gates);

  return { gate, gate7, passed };
});

const closeFailed = (step: string, errorClass = "Error") =>
  GrantSqlFailed.make({ step, phase: "close", sqlstate: null, errorClass });

const failures = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit)
    ? Function.pipe(
        exit.cause.reasons,
        Array.filter(Cause.isFailReason),
        Array.map(({ error }) => error),
      )
    : [];

describe("rotation fixture gate 6 retirement", () => {
  it.effect("passes when retirement is observed and both held sessions close", () =>
    Effect.gen(function* () {
      const outcome = yield* gate6("succeeds", "succeeds", Effect.succeed(observation));

      expect(outcome.gate).toStrictEqual(Exit.void);
      expect(outcome.gate7).toStrictEqual(Exit.void);
      expect(outcome.passed).toBe(6);
    }),
  );

  for (const [name, direct, pooled, expected] of [
    ["the pooled session's close", "succeeds", "fails", [closeFailed("held pooled A")]],
    ["the direct session's close", "fails", "succeeds", [closeFailed("held direct A")]],
    ["both closes", "fails", "fails", [closeFailed("held pooled A"), closeFailed("held direct A")]],
  ] as const) {
    it.effect(`fails and keeps gate 7 closed when ${name} fails after the observation`, () =>
      Effect.gen(function* () {
        const outcome = yield* gate6(direct, pooled, Effect.succeed(observation));

        expect(failures(outcome.gate)).toStrictEqual(expected);
        expect(Exit.isFailure(outcome.gate7)).toBe(true);
        expect(outcome.passed).toBe(5);
      }),
    );
  }

  it.effect("fails and keeps gate 7 closed when a close passes its deadline", () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(gate6("hangs", "succeeds", Effect.succeed(observation)));

      yield* TestClock.adjust("30 seconds");

      const outcome = yield* Fiber.join(fiber);

      expect(failures(outcome.gate)).toStrictEqual([closeFailed("held direct A", "Deadline")]);
      expect(Exit.isFailure(outcome.gate7)).toBe(true);
      expect(outcome.passed).toBe(5);
    }),
  );

  it.effect("keeps both the retirement failure and the close failure", () =>
    Effect.gen(function* () {
      const outcome = yield* gate6("succeeds", "fails", Effect.fail(RetireFailed.make({ step: "revoke" })));

      expect(failures(outcome.gate)).toStrictEqual([
        RetireFailed.make({ step: "revoke" }),
        closeFailed("held pooled A"),
      ]);
      // oxlint-disable-next-line effecttsgo/missed-pipeable-opportunity -- `outcome.gate.pipe(Exit.isFailure, assert)` drops the assertion signature that narrows `outcome.gate` for the `.cause` read below.
      assert(Exit.isFailure(outcome.gate));
      expect(
        Function.pipe(
          outcome.gate.cause.reasons,
          Array.filter(Cause.isDieReason),
          Array.map(({ defect }) => defect),
        ),
      ).toStrictEqual(["No retirement was observed."]);
      expect(outcome.passed).toBe(5);
    }),
  );
});

const deleted = (fresh: FreshLogin): AfterDelete => ({
  apiAbsence: "NotFound",
  catalogCount: 0,
  heldDirect: { select1: "ran", protectedRead: "42501" },
  heldPooled: { select1: "ran", protectedRead: "42501" },
  fresh,
  controlB: { ok: "ran" },
  kept: { expectedUserId: "user-1", actor: { userId: "user-1", role: "client", status: "onboarded" } },
});

describe("rotation fixture deleted-login refusal", () => {
  it("accepts the recorded authentication refusal with B healthy", () => {
    expect(() => expectDeletedLogin(deleted({ connected: false, phase: "connect", sqlstate: "28P01" }))).not.toThrow();
  });

  for (const [name, fresh] of [
    ["a transport failure", { connected: false, phase: "connect", sqlstate: "08006" }],
    ["a protocol refusal", { connected: false, phase: "connect", sqlstate: "08P01" }],
    ["a refusal without a SQLSTATE", { connected: false, phase: "connect", sqlstate: null }],
    ["a successful connection", { connected: true, select1: "ran", protectedRead: "42501" }],
  ] as const) {
    it(`rejects ${name} although B stays healthy`, () => {
      expect(() => expectDeletedLogin(deleted(fresh))).toThrow();
    });
  }
});

const freshStep = "fresh A after delete";

const freshSession = (close: Close, sqlstate: string | null = "28P01") =>
  withConnected(
    freshStep,
    () => scriptedPg(() => ({ rows: [] }), close, { sqlstate }).client,
    () => Effect.succeed({ select1: "ran", protectedRead: "ran" }),
  );

const freshGate = Effect.fnUntraced(function* (close: Close, sqlstate: string | null = "28P01") {
  const gates = yield* Ref.make(5);

  const gate = yield* Effect.exit(
    Effect.gen(function* () {
      const result = yield* freshLogin(freshSession(close, sqlstate));

      expectDeletedLogin(deleted(result));
      yield* passGate(gates, 6);

      return result;
    }),
  );

  const next = yield* Effect.exit(requireGate(gates, 6));
  const passed = yield* Ref.get(gates);

  return { gate, next, passed };
});

const freshConnectFailure = (sqlstate: string | null = "28P01") =>
  GrantSqlFailed.make({ step: freshStep, phase: "connect", sqlstate, errorClass: "error" });

describe("fresh login checked cleanup", () => {
  it.effect("observes a deleted login after its refused connection closes successfully", () =>
    Effect.gen(function* () {
      const result = yield* freshGate("succeeds");

      expect(result).toStrictEqual({
        gate: Exit.succeed({ connected: false, phase: "connect", sqlstate: "28P01" }),
        next: Exit.void,
        passed: 6,
      });
    }),
  );

  it.effect("retains both authentication and close failures and keeps the next gate closed", () =>
    Effect.gen(function* () {
      const result = yield* freshGate("fails");

      expect(failures(result.gate)).toStrictEqual([freshConnectFailure(), closeFailed(freshStep)]);
      expect(Exit.isFailure(result.next)).toBe(true);
      expect(result.passed).toBe(5);
    }),
  );

  it.effect("retains a close deadline beside the refused login and keeps the next gate closed", () =>
    Effect.gen(function* () {
      const running = yield* Effect.forkChild(freshGate("hangs"));

      yield* TestClock.adjust("30 seconds");

      const result = yield* Fiber.join(running);

      expect(failures(result.gate)).toStrictEqual([freshConnectFailure(), closeFailed(freshStep, "Deadline")]);
      expect(Exit.isFailure(result.next)).toBe(true);
      expect(result.passed).toBe(5);
    }),
  );

  for (const sqlstate of ["08006", "08P01", null]) {
    it.effect(
      `preserves a connect failure with SQLSTATE ${sqlstate} rather than recording authentication refusal`,
      () =>
        Effect.gen(function* () {
          const result = yield* freshSession("succeeds", sqlstate).pipe(freshLogin, Effect.exit);

          expect(failures(result)).toStrictEqual([freshConnectFailure(sqlstate)]);
        }),
    );
  }

  for (const [name, extra] of [
    ["a defect", Cause.die("fixture defect")],
    ["an interruption", Cause.interrupt(42)],
  ] as const) {
    it.effect(`preserves ${name} alongside an otherwise valid authentication refusal`, () =>
      Effect.gen(function* () {
        const cause = Cause.combine(Cause.fail(freshConnectFailure()), extra);
        const result = yield* cause.pipe(Effect.failCause, freshLogin, Effect.exit);

        // oxlint-disable-next-line effecttsgo/missed-pipeable-opportunity -- `result.pipe(Exit.isFailure, assert)` drops the assertion signature that narrows `result` for the `.cause` read below.
        assert(Exit.isFailure(result));
        expect(result.cause).toStrictEqual(cause);
      }),
    );
  }

  it.effect("preserves a connected session's successful observations", () =>
    Effect.gen(function* () {
      const result = yield* freshLogin(
        withConnected(
          freshStep,
          () => scriptedPg(() => ({ rows: [] })).client,
          () => Effect.succeed({ select1: "ran", protectedRead: "42501" }),
        ),
      );

      expect(result).toStrictEqual({ connected: true, select1: "ran", protectedRead: "42501" });
    }),
  );
});
