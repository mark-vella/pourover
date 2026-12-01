import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect, it } from "@effect/vitest";

import {
  AccountWriteRefused,
  AccountWriteRpcs,
  AuthUserLookupFailed,
  AuthUserMissing,
  AuthUserTarget,
} from "@pourover/auth/AuthRpcs";
import { UserId } from "@pourover/onboarding/UserId";

import type { AuthWorkerRpc } from "../../../src/auth/ActorLookup.ts";
import { AuthUserDirectory, AuthUserLookupUnavailable } from "../../../src/onboarding/maintenance/AuthUserDirectory.ts";
import { makeCloudflareNativeRpcHandler } from "../../../src/rpc/CloudflareNativeRpcHandler.ts";
import { withLogLines } from "../../support/withLogLines.ts";

const accountWriteKey = Redacted.make("5d0c9e1f7a3b48e2b6c1d9f04a7e3b2c8f6d1a0e9b4c7f2a5e8d3b6c9f0a1e4d");

const configuredKey = Effect.succeedSome(accountWriteKey);

const sam = AuthUserTarget.cases.UserId.make({ userId: "u-sam" });

type Described = Effect.Effect<
  { readonly userId: string; readonly kind: "client" | "not-client" },
  AuthUserMissing | AuthUserLookupFailed | AccountWriteRefused
>;

const authWorker = Effect.fnUntraced(function* (described: Described) {
  const keys: Array<string> = [];

  const handlers = yield* AccountWriteRpcs.toHandlers({
    MarkOnboarded: () => Effect.die("the directory never marks an account"),
    GetContact: () => Effect.die("the directory never reads a contact"),
    DeleteAuthUser: () => Effect.die("the directory never deletes an account"),
    DescribeAuthUser: ({ accountWriteKey: presentedKey }) =>
      Effect.sync(() => keys.push(Redacted.value(presentedKey))).pipe(Effect.andThen(described)),
  });

  const call = yield* makeCloudflareNativeRpcHandler(AccountWriteRpcs).pipe(Effect.provideContext(handlers));

  const auth: AuthWorkerRpc = {
    call: (request) => call(structuredClone(request)).pipe(Effect.map((batch) => structuredClone(batch))),
  };

  return { auth, keys };
});

const unavailableLine = (error: string) => `level=WARN message="Auth user lookup unavailable" error=${error}`;

it.effect("answers the auth Worker's user, and none for a user it does not hold, logging neither", () =>
  Effect.gen(function* () {
    const outcomes = yield* Effect.forEach(
      [Effect.succeed({ userId: "u-sam", kind: "client" as const }), Effect.fail(AuthUserMissing.make({}))],
      (described) =>
        Effect.gen(function* () {
          const { auth, keys } = yield* authWorker(described);
          const directory = yield* AuthUserDirectory.make(Effect.succeed(auth), configuredKey);
          const { result, lines } = yield* withLogLines(directory.describe(sam));

          return { result, lines, keys };
        }),
      { concurrency: 1 },
    );

    expect(outcomes).toStrictEqual([
      {
        result: Option.some({ userId: UserId.make("u-sam"), kind: "client" }),
        lines: [],
        keys: [Redacted.value(accountWriteKey)],
      },
      { result: Option.none(), lines: [], keys: [Redacted.value(accountWriteKey)] },
    ]);
  }),
);

it.effect("reports a failed lookup and a refused key as unavailable, never as a missing user", () =>
  Effect.gen(function* () {
    const outcomes = yield* Effect.forEach(
      [AuthUserLookupFailed.make({}), AccountWriteRefused.make({})],
      (failure) =>
        Effect.gen(function* () {
          const { auth } = yield* authWorker(failure.pipe(Effect.fail));
          const directory = yield* AuthUserDirectory.make(Effect.succeed(auth), configuredKey);

          return yield* withLogLines(directory.describe(sam).pipe(Effect.flip));
        }),
      { concurrency: 1 },
    );

    expect(outcomes).toStrictEqual([
      { result: AuthUserLookupUnavailable.make({}), lines: [unavailableLine("AuthUserLookupFailed")] },
      { result: AuthUserLookupUnavailable.make({}), lines: [unavailableLine("AccountWriteRefused")] },
    ]);
  }),
);

it.effect("reports a missing key as unavailable without calling the auth Worker", () =>
  Effect.gen(function* () {
    const { auth, keys } = yield* authWorker(Effect.die("a directory without a key never calls"));
    const directory = yield* AuthUserDirectory.make(Effect.succeed(auth), Effect.succeedNone);
    const { result, lines } = yield* withLogLines(directory.describe(sam).pipe(Effect.flip));

    expect({ result, lines, keys }).toStrictEqual({
      result: AuthUserLookupUnavailable.make({}),
      lines: [unavailableLine("AccountWriteKeyMissing")],
      keys: [],
    });
  }),
);

it.effect("reports an unreachable auth Worker as unavailable", () =>
  Effect.gen(function* () {
    const unreachable: AuthWorkerRpc = {
      call: () => Effect.fail(new Cloudflare.Workers.RpcCallError({ method: "call", cause: "binding missing" })),
    };

    const directory = yield* AuthUserDirectory.make(Effect.succeed(unreachable), configuredKey);
    const { result, lines } = yield* withLogLines(directory.describe(sam).pipe(Effect.flip));

    expect({ result, lines }).toStrictEqual({
      result: AuthUserLookupUnavailable.make({}),
      lines: [unavailableLine("RpcClientError")],
    });
  }),
);

it.effect("gives up on an auth Worker that has not answered after 4 seconds", () =>
  Effect.gen(function* () {
    const silent: AuthWorkerRpc = { call: () => Effect.never };
    const directory = yield* AuthUserDirectory.make(Effect.succeed(silent), configuredKey);
    const attempt = yield* withLogLines(directory.describe(sam).pipe(Effect.flip)).pipe(Effect.forkChild);

    yield* TestClock.adjust("3999 millis");
    const pendingAt3999ms = yield* Effect.sync(() => attempt.pollUnsafe() === undefined);
    yield* TestClock.adjust("1 milli");
    const { result, lines } = yield* Fiber.join(attempt);

    expect({ pendingAt3999ms, result, lines }).toStrictEqual({
      pendingAt3999ms: true,
      result: AuthUserLookupUnavailable.make({}),
      lines: [unavailableLine("TimeoutError")],
    });
  }),
);
