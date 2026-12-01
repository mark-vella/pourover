import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import { describe, expect, it } from "@effect/vitest";

import { BackofficeUnavailable, EmployeeCreationUnavailable, EmployeeEmail } from "@pourover/auth/BackofficeRpcs";

import { BackofficeAuth } from "../../src/backoffice/BackofficeAuth.ts";
import { withLogLines } from "../support/withLogLines.ts";

// Built as every stage builds it, with nothing providing BackofficeCallDeadline, over an auth Worker that never
// answers. So these cases hold the deadline every stage runs with, 10 seconds, by behaviour.
const silentAuthWorker = Effect.succeed({ call: () => Effect.never });

const credentials = {
  accessAssertion: Redacted.make("access-assertion"),
  cookie: Redacted.make("session=owner"),
};

const atTheDeadline = Effect.fnUntraced(function* <A, E>(call: Effect.Effect<A, E>) {
  const fiber = yield* call.pipe(Effect.exit, withLogLines, Effect.forkChild);

  yield* TestClock.adjust("9999 millis");
  const pendingAt9999ms = yield* Effect.sync(() => fiber.pollUnsafe() === undefined);
  yield* TestClock.adjust("1 milli");
  const { result, lines } = yield* Fiber.join(fiber);

  return { pendingAt9999ms, exit: result, lines };
});

describe("BackofficeAuth", () => {
  // The service holds no state, so its cases may share it.
  it.layer(BackofficeAuth.layerWith(silentAuthWorker))((withAuth) => {
    withAuth.effect(
      "answers BackofficeUnavailable when the auth Worker has not answered GetBackofficeIdentity after 10 seconds",
      () =>
        Effect.gen(function* () {
          const auth = yield* BackofficeAuth;

          const outcome = yield* atTheDeadline(auth.getIdentity(credentials));

          expect(outcome).toStrictEqual({
            pendingAt9999ms: true,
            exit: Exit.fail(BackofficeUnavailable.make({})),
            lines: ['level=WARN message="Backoffice call failed" operation=GetBackofficeIdentity failure=deadline'],
          });
        }),
    );

    withAuth.effect(
      "answers EmployeeCreationUnavailable when the auth Worker has not answered CreateEmployeeAccount after 10 seconds",
      () =>
        Effect.gen(function* () {
          const auth = yield* BackofficeAuth;
          const email = yield* Schema.decodeEffect(EmployeeEmail)("ada@example.test");

          const outcome = yield* atTheDeadline(auth.createEmployeeAccount({ ...credentials, name: "Ada", email }));

          expect(outcome).toStrictEqual({
            pendingAt9999ms: true,
            exit: Exit.fail(EmployeeCreationUnavailable.make({})),
            lines: ['level=WARN message="Backoffice call failed" operation=CreateEmployeeAccount failure=deadline'],
          });
        }),
    );
  });
});
