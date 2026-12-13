import { runtimeConfigProvider } from "alchemy/Runtime";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect, it } from "@effect/vitest";

import {
  AccountDeleted,
  AccountNotOnboardable,
  AccountWriteRefused,
  AccountWriteRpcs,
  AccountNotDeletable as AuthAccountNotDeletable,
  AccountUpdateFailed as AuthAccountUpdateFailed,
} from "@pourover/auth/AuthRpcs";
import {
  AccountNotDeletable,
  AccountNotWritable,
  AccountUpdateFailed,
  AccountWriteConfigurationFailed,
} from "@pourover/onboarding/AccountStatus.external";
import { UserId } from "@pourover/onboarding/UserId";

import { readAccountWriteKey } from "../../src/auth/AccountWriteKey.ts";
import type { AuthWorkerRpc } from "../../src/auth/ActorLookup.ts";
import { makeAccountStatus, readAccountResolution } from "../../src/onboarding/AccountStatus.ts";
import { makeCloudflareNativeRpcHandler } from "../../src/rpc/CloudflareNativeRpcHandler.ts";
import { withLogLines } from "../support/withLogLines.ts";

const accountWriteKey = Redacted.make("5d0c9e1f7a3b48e2b6c1d9f04a7e3b2c8f6d1a0e9b4c7f2a5e8d3b6c9f0a1e4d");

const configuredKey = Effect.succeedSome(accountWriteKey);

const recorded = "record";

const ada = { userId: UserId.make("user-ada") };

type DeleteOutcome = Effect.Effect<
  typeof AccountDeleted.Type,
  AuthAccountUpdateFailed | AccountWriteRefused | AuthAccountNotDeletable
>;

const authWorker = Effect.fnUntraced(function* (
  markOnboarded: Effect.Effect<void, AuthAccountUpdateFailed | AccountWriteRefused | AccountNotOnboardable>,
  deleteAuthUser: DeleteOutcome = Effect.die("the account status never deletes an account"),
) {
  const marked: Array<{ readonly userId: string; readonly accountWriteKey: string }> = [];
  const deleted: Array<{ readonly userId: string; readonly accountWriteKey: string }> = [];

  const handlers = yield* AccountWriteRpcs.toHandlers({
    MarkOnboarded: ({ userId, accountWriteKey: presentedKey }) =>
      Effect.sync(() => marked.push({ userId, accountWriteKey: Redacted.value(presentedKey) })).pipe(
        Effect.andThen(markOnboarded),
      ),
    GetContact: () => Effect.die("the account status never reads a contact"),
    DescribeAuthUser: () => Effect.die("the account status never describes a user"),
    DeleteAuthUser: ({ userId, accountWriteKey: presentedKey }) =>
      Effect.sync(() => deleted.push({ userId, accountWriteKey: Redacted.value(presentedKey) })).pipe(
        Effect.andThen(deleteAuthUser),
      ),
  });

  const call = yield* makeCloudflareNativeRpcHandler(AccountWriteRpcs).pipe(Effect.provideContext(handlers));

  const auth: AuthWorkerRpc = {
    call: (request) => call(structuredClone(request)).pipe(Effect.map((batch) => structuredClone(batch))),
  };

  return { auth, marked, deleted };
});

it.effect("marks the user onboarded through the auth Worker with the account write key, binding it once", () =>
  Effect.gen(function* () {
    const { auth, marked } = yield* authWorker(Effect.void);
    let binds = 0;

    const accountStatus = yield* makeAccountStatus(
      Effect.sync(() => {
        binds += 1;

        return auth;
      }),
      configuredKey,
      recorded,
    );

    yield* accountStatus.markOnboarded(ada);
    yield* accountStatus.markOnboarded(ada);

    const sent = { userId: "user-ada", accountWriteKey: Redacted.value(accountWriteKey) };

    expect({ binds, marked }).toStrictEqual({ binds: 1, marked: [sent, sent] });
  }),
);

it.effect("fails as misconfigured without calling the auth Worker when the Onboarding Worker has no key", () =>
  Effect.gen(function* () {
    const { auth, marked } = yield* authWorker(Effect.void);
    const accountStatus = yield* makeAccountStatus(Effect.succeed(auth), Effect.succeedNone, recorded);
    const error = yield* Effect.flip(accountStatus.markOnboarded(ada));

    expect({ error, marked }).toStrictEqual({ error: AccountWriteConfigurationFailed.make({}), marked: [] });
  }),
);

it.effect("reports the auth Worker's failed account update as onboarding's account update failure", () =>
  Effect.gen(function* () {
    const { auth } = yield* authWorker(AuthAccountUpdateFailed.make({}).pipe(Effect.fail));
    const accountStatus = yield* makeAccountStatus(Effect.succeed(auth), configuredKey, recorded);
    const error = yield* Effect.flip(accountStatus.markOnboarded(ada));

    expect(error).toBeInstanceOf(AccountUpdateFailed);
  }),
);

it.effect("reports an unreachable auth Worker as onboarding's account update failure", () =>
  Effect.gen(function* () {
    const unreachable: AuthWorkerRpc = {
      call: () => Effect.fail(new Cloudflare.Workers.RpcCallError({ method: "call", cause: "binding missing" })),
    };

    const accountStatus = yield* makeAccountStatus(Effect.succeed(unreachable), configuredKey, recorded);
    const error = yield* Effect.flip(accountStatus.markOnboarded(ada));

    expect(error).toBeInstanceOf(AccountUpdateFailed);
  }),
);

it.effect("reports the auth Worker's refused key as a configuration failure, logging it as an error", () =>
  Effect.gen(function* () {
    const { auth } = yield* authWorker(AccountWriteRefused.make({}).pipe(Effect.fail));
    const accountStatus = yield* makeAccountStatus(Effect.succeed(auth), configuredKey, recorded);
    const { result: error, lines } = yield* withLogLines(accountStatus.markOnboarded(ada).pipe(Effect.flip));

    expect({ error, lines }).toStrictEqual({
      error: AccountWriteConfigurationFailed.make({}),
      lines: [
        'level=ERROR message="Account write configuration failed" operation=MarkOnboarded error=AccountWriteRefused',
      ],
    });
  }),
);

it.effect("reports each not-onboardable account as not writable, keeping the auth Worker's reason", () =>
  Effect.gen(function* () {
    const outcomes = yield* Effect.forEach(
      ["missing-user", "disallowed-status"] as const,
      (reason) =>
        Effect.gen(function* () {
          const { auth } = yield* authWorker(AccountNotOnboardable.make({ reason }).pipe(Effect.fail));
          const accountStatus = yield* makeAccountStatus(Effect.succeed(auth), configuredKey, recorded);

          return yield* withLogLines(accountStatus.markOnboarded(ada).pipe(Effect.flip));
        }),
      { concurrency: 1 },
    );

    expect(outcomes).toStrictEqual([
      {
        result: AccountNotWritable.make({ reason: "missing-user" }),
        lines: [
          'level=WARN message="Account not writable" operation=MarkOnboarded reason=missing-user resolution=record',
        ],
      },
      {
        result: AccountNotWritable.make({ reason: "disallowed-status" }),
        lines: [
          'level=WARN message="Account not writable" operation=MarkOnboarded reason=disallowed-status resolution=record',
        ],
      },
    ]);
  }),
);

const resolutionAt = (env: Record<string, string>) =>
  readAccountResolution.pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.orElse(
        ConfigProvider.fromUnknown({ ALCHEMY_PHASE: "runtime" }),
        runtimeConfigProvider(ConfigProvider.fromUnknown(env, { preserveEmptyStrings: true })),
      ),
    ),
  );

it.effect(
  "retries a not-onboardable account unless ACCOUNT_RESOLUTION is record, so a default deploy records none",
  () =>
    Effect.gen(function* () {
      const outcomes = yield* Effect.forEach(
        [{}, { ACCOUNT_RESOLUTION: "" }, { ACCOUNT_RESOLUTION: "yes" }, { ACCOUNT_RESOLUTION: "record" }],
        (env) =>
          Effect.gen(function* () {
            const { auth, marked } = yield* authWorker(
              AccountNotOnboardable.make({ reason: "missing-user" }).pipe(Effect.fail),
            );

            const { result, lines } = yield* withLogLines(
              resolutionAt(env).pipe(
                Effect.flatMap((resolution) => makeAccountStatus(Effect.succeed(auth), configuredKey, resolution)),
                Effect.flatMap((accountStatus) => Effect.flip(accountStatus.markOnboarded(ada))),
              ),
            );

            return { result, lines, writes: marked.length };
          }),
        { concurrency: 1 },
      );

      const retried = (...setting: ReadonlyArray<string>) => ({
        result: AccountUpdateFailed.make({}),
        lines: [
          ...setting,
          'level=WARN message="Account not writable" operation=MarkOnboarded reason=missing-user resolution=retry',
        ],
        writes: 1,
      });

      expect(outcomes).toStrictEqual([
        retried(),
        retried('level=WARN message="Account resolution setting invalid"'),
        retried('level=WARN message="Account resolution setting invalid"'),
        {
          result: AccountNotWritable.make({ reason: "missing-user" }),
          lines: [
            'level=WARN message="Account not writable" operation=MarkOnboarded reason=missing-user resolution=record',
          ],
          writes: 1,
        },
      ]);
    }),
);

it.effect("gives up on an auth Worker that has not answered after 4 seconds, logging the timeout", () =>
  Effect.gen(function* () {
    const silent: AuthWorkerRpc = { call: () => Effect.never };
    const accountStatus = yield* makeAccountStatus(Effect.succeed(silent), configuredKey, recorded);

    const attempt = yield* withLogLines(accountStatus.markOnboarded(ada).pipe(Effect.flip)).pipe(Effect.forkChild);

    yield* TestClock.adjust("3999 millis");
    const pendingAt3999ms = yield* Effect.sync(() => attempt.pollUnsafe() === undefined);
    yield* TestClock.adjust("1 milli");
    const { result: error, lines } = yield* Fiber.join(attempt);

    expect({ pendingAt3999ms, error, lines }).toStrictEqual({
      pendingAt3999ms: true,
      error: AccountUpdateFailed.make({}),
      lines: ['level=WARN message="Account update failed" operation=MarkOnboarded error=TimeoutError'],
    });
  }),
);

// A deployed Worker reads Config through the provider below
// (alchemy/src/Workers/Worker.ts:142-153). Its fallback re-reads a missing value from env and
// keeps an empty string (alchemy/src/Runtime.ts:101-121), so an empty ACCOUNT_WRITE_KEY arrives as "".
it.effect("treats an empty ACCOUNT_WRITE_KEY as no key, failing as misconfigured without calling the auth Worker", () =>
  Effect.gen(function* () {
    const { auth, marked } = yield* authWorker(Effect.void);

    const env = { ACCOUNT_WRITE_KEY: "" };

    const emptyKeyConfig = ConfigProvider.orElse(
      ConfigProvider.fromUnknown({ ALCHEMY_PHASE: "runtime" }),
      runtimeConfigProvider(ConfigProvider.fromUnknown(env, { preserveEmptyStrings: true })),
    );

    const { result: error, lines } = yield* withLogLines(
      Effect.gen(function* () {
        const accountStatus = yield* makeAccountStatus(
          Effect.succeed(auth),
          readAccountWriteKey.pipe(Effect.provideService(ConfigProvider.ConfigProvider, emptyKeyConfig)),
          recorded,
        );

        return yield* Effect.flip(accountStatus.markOnboarded(ada));
      }),
    );

    expect({ error, marked, lines }).toStrictEqual({
      error: AccountWriteConfigurationFailed.make({}),
      marked: [],
      lines: [
        'level=WARN message="Account write key invalid"',
        'level=ERROR message="Account write configuration failed" operation=MarkOnboarded error=AccountWriteKeyMissing',
      ],
    });
  }),
);

const neverWrites = Effect.die("the account status never marks an account onboarded here");

it.effect("deletes the auth user through the auth Worker with the account write key, every time it is asked", () =>
  Effect.gen(function* () {
    const { auth, deleted } = yield* authWorker(neverWrites, Effect.succeed(AccountDeleted.make({})));
    const accountStatus = yield* makeAccountStatus(Effect.succeed(auth), configuredKey, recorded);

    yield* accountStatus.deleteAuthUser(ada);
    yield* accountStatus.deleteAuthUser(ada);

    const sent = { userId: "user-ada", accountWriteKey: Redacted.value(accountWriteKey) };

    expect(deleted).toStrictEqual([sent, sent]);
  }),
);

it.effect("reports an account the auth Worker will not delete as not deletable", () =>
  Effect.gen(function* () {
    const { auth } = yield* authWorker(neverWrites, Effect.fail(AuthAccountNotDeletable.make({})));
    const accountStatus = yield* makeAccountStatus(Effect.succeed(auth), configuredKey, recorded);
    const { result: error, lines } = yield* withLogLines(accountStatus.deleteAuthUser(ada).pipe(Effect.flip));

    expect({ error, lines }).toStrictEqual({ error: AccountNotDeletable.make({}), lines: [] });
  }),
);

it.effect("reports a failed or unreachable auth delete as a failed update, so the deletion is tried again", () =>
  Effect.gen(function* () {
    const { auth } = yield* authWorker(neverWrites, Effect.fail(AuthAccountUpdateFailed.make({})));

    const unreachable: AuthWorkerRpc = {
      call: () => Effect.fail(new Cloudflare.Workers.RpcCallError({ method: "call", cause: "reply lost" })),
    };

    const outcomes = yield* Effect.forEach(
      [auth, unreachable],
      (worker) =>
        makeAccountStatus(Effect.succeed(worker), configuredKey, recorded).pipe(
          Effect.flatMap((accountStatus) => withLogLines(accountStatus.deleteAuthUser(ada).pipe(Effect.flip))),
        ),
      { concurrency: 1 },
    );

    expect(outcomes).toStrictEqual([
      {
        result: AccountUpdateFailed.make({}),
        lines: ['level=WARN message="Account update failed" operation=DeleteAuthUser error=AccountUpdateFailed'],
      },
      {
        result: AccountUpdateFailed.make({}),
        lines: ['level=WARN message="Account update failed" operation=DeleteAuthUser error=RpcClientError'],
      },
    ]);
  }),
);

it.effect("fails a delete as misconfigured without calling the auth Worker when the Onboarding Worker has no key", () =>
  Effect.gen(function* () {
    const { auth, deleted } = yield* authWorker(neverWrites, Effect.succeed(AccountDeleted.make({})));
    const accountStatus = yield* makeAccountStatus(Effect.succeed(auth), Effect.succeedNone, recorded);
    const { result: error, lines } = yield* withLogLines(accountStatus.deleteAuthUser(ada).pipe(Effect.flip));

    expect({ error, deleted, lines }).toStrictEqual({
      error: AccountWriteConfigurationFailed.make({}),
      deleted: [],
      lines: [
        'level=ERROR message="Account write configuration failed" operation=DeleteAuthUser error=AccountWriteKeyMissing',
      ],
    });
  }),
);

it.effect("reports the auth Worker's refused key on a delete as a configuration failure, logging it as an error", () =>
  Effect.gen(function* () {
    const { auth } = yield* authWorker(neverWrites, Effect.fail(AccountWriteRefused.make({})));
    const accountStatus = yield* makeAccountStatus(Effect.succeed(auth), configuredKey, recorded);
    const { result: error, lines } = yield* withLogLines(accountStatus.deleteAuthUser(ada).pipe(Effect.flip));

    expect({ error, lines }).toStrictEqual({
      error: AccountWriteConfigurationFailed.make({}),
      lines: [
        'level=ERROR message="Account write configuration failed" operation=DeleteAuthUser error=AccountWriteRefused',
      ],
    });
  }),
);

it.effect("gives up on an auth delete that has not answered after 4 seconds, logging the timeout", () =>
  Effect.gen(function* () {
    const silent: AuthWorkerRpc = { call: () => Effect.never };
    const accountStatus = yield* makeAccountStatus(Effect.succeed(silent), configuredKey, recorded);

    const attempt = yield* withLogLines(accountStatus.deleteAuthUser(ada).pipe(Effect.flip)).pipe(Effect.forkChild);

    yield* TestClock.adjust("3999 millis");
    const pendingAt3999ms = yield* Effect.sync(() => attempt.pollUnsafe() === undefined);
    yield* TestClock.adjust("1 milli");
    const { result: error, lines } = yield* Fiber.join(attempt);

    expect({ pendingAt3999ms, error, lines }).toStrictEqual({
      pendingAt3999ms: true,
      error: AccountUpdateFailed.make({}),
      lines: ['level=WARN message="Account update failed" operation=DeleteAuthUser error=TimeoutError'],
    });
  }),
);
