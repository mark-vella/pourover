import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import { expect, it } from "@effect/vitest";

import { GrantSqlFailed, withConnected } from "../../src/auth/GrantSql.ts";

const held = () => {
  let settle = { resolve: () => {}, reject: (_error: Error) => {} };

  // oxlint-disable-next-line effecttsgo/new-promise -- the fake pg client's connect and end must return a Promise, which each test settles by hand
  const promise = new Promise<void>((resolve, reject) => {
    settle = { resolve: () => resolve(), reject };
  });

  // Rejecting before the client returns this promise is not an unhandled rejection.
  promise.catch(() => undefined);

  return { promise, resolve: () => settle.resolve(), reject: (error: Error) => settle.reject(error) };
};

const heldClient = () => {
  const events: globalThis.Array<string> = [];
  const connecting = held();
  const ending = held();

  const client = {
    connect: () => {
      events.push("connect");

      return connecting.promise;
    },
    end: () => {
      events.push("end");

      return ending.promise;
    },
  };

  return { client, events, connecting, ending };
};

const settled = Effect.callback<void>((resume) => {
  setImmediate(() => resume(Effect.void));
}).pipe(Effect.repeat({ times: 3 }));

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const failuresOf = (exit: Exit.Exit<unknown, unknown> | undefined) =>
  exit !== undefined && Exit.isFailure(exit)
    ? Array.flatMap(exit.cause.reasons, (reason) => (Cause.isFailReason(reason) ? [reason.error] : []))
    : [];

it.effect("a session that connects runs use, then closes", () =>
  Effect.gen(function* () {
    const { client, events, connecting, ending } = heldClient();

    connecting.resolve();
    ending.resolve();

    const used = yield* withConnected(
      "probe",
      () => client,
      () => Effect.sync(() => events.push("use")),
    );

    expect(used).toBe(2);
    expect(events).toEqual(["connect", "use", "end"]);
  }),
);

it.effect("an interrupted connect ends only once its close settles, and a late connect never reaches use", () =>
  Effect.gen(function* () {
    const { client, events, connecting, ending } = heldClient();

    const session = yield* Effect.forkChild(
      withConnected(
        "probe",
        () => client,
        () => Effect.sync(() => events.push("use")),
      ),
    );

    yield* settled;

    const interrupting = yield* session.pipe(Fiber.interrupt, Effect.forkChild);

    yield* settled;

    const whileClosing = { events: [...events], ended: session.pollUnsafe() !== undefined };

    connecting.resolve();
    yield* settled;
    ending.resolve();
    yield* Fiber.join(interrupting);

    const exit = session.pollUnsafe();

    expect(whileClosing).toEqual({ events: ["connect", "end"], ended: false });
    expect(events).toEqual(["connect", "end"]);
    expect(exit !== undefined && Exit.hasInterrupts(exit)).toBe(true);
  }),
);

it.effect("a failed connect and a failed close both reach the caller, without the driver's messages", () =>
  Effect.gen(function* () {
    const { client, events, connecting, ending } = heldClient();

    connecting.reject(new Error("connect to secret-host.invalid refused"));
    ending.reject(new TypeError("close of secret-host.invalid failed"));

    const exit = yield* Effect.exit(
      withConnected(
        "probe",
        () => client,
        () => Effect.sync(() => events.push("use")),
      ),
    );

    const failures = failuresOf(exit);

    const encoded = yield* encodeJson(failures).pipe(Effect.orDie);

    expect(failures).toEqual([
      GrantSqlFailed.make({ step: "probe", phase: "connect", sqlstate: null, errorClass: "Error" }),
      GrantSqlFailed.make({ step: "probe", phase: "close", sqlstate: null, errorClass: "TypeError" }),
    ]);
    expect(encoded).not.toContain("secret-host");
    expect(events).toEqual(["connect", "end"]);
  }),
);

it.effect("a close that never settles fails the session at its deadline rather than claiming it closed", () =>
  Effect.gen(function* () {
    const { client, events, connecting } = heldClient();

    connecting.reject(new Error("refused"));

    const session = yield* Effect.forkChild(
      withConnected(
        "probe",
        () => client,
        () => Effect.sync(() => events.push("use")),
      ),
    );

    yield* settled;

    const beforeDeadline = session.pollUnsafe() !== undefined;

    yield* TestClock.adjust("25 seconds");
    yield* settled;

    const failures = failuresOf(session.pollUnsafe());

    expect(beforeDeadline).toBe(false);
    expect(failures).toEqual([
      GrantSqlFailed.make({ step: "probe", phase: "connect", sqlstate: null, errorClass: "Error" }),
      GrantSqlFailed.make({ step: "probe", phase: "close", sqlstate: null, errorClass: "Deadline" }),
    ]);
  }),
);
