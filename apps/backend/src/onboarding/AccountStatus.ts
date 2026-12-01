import * as Alchemy from "alchemy";
import type * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import type * as RpcClientError from "effect/rpc/RpcClientError";
import * as Schema from "effect/Schema";

import * as Cloudflare from "@alchemy.run/cloudflare";

import {
  type AccountNotOnboardable,
  type AccountWriteRefused,
  AccountWriteRpcs,
  type AccountUpdateFailed as AuthAccountUpdateFailed,
} from "@pourover/auth/AuthRpcs";
import {
  AccountNotDeletable,
  AccountNotWritable,
  AccountStatus,
  AccountUpdateFailed,
  AccountWriteConfigurationFailed,
} from "@pourover/onboarding/AccountStatus.external";
import { AccountResolution } from "@pourover/onboarding/Client/AccountResolutionAuthority.context";
import type { UserId } from "@pourover/onboarding/UserId";

import { readAccountWriteKey } from "../auth/AccountWriteKey.ts";
import { type AuthWorkerRpc, authWorkerDeadline, authWorkerUnreachable } from "../auth/ActorLookup.ts";
import { AuthWorker } from "../auth/binding.ts";
// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- This factory builds a transport client, not an Effect service implementation.
import { makeCloudflareNativeRpcClient } from "../rpc/CloudflareNativeRpcClient.ts";

// The Onboarding Worker has no key to send, so the account write cannot be authorized.
export class AccountWriteKeyMissing extends Schema.TaggedError<
  AccountWriteKeyMissing,
  { readonly brand: unique symbol }
>()("AccountWriteKeyMissing", {}) {}

type AccountWriteOperation = "MarkOnboarded" | "DeleteAuthUser";

const misconfigured = (operation: AccountWriteOperation) => (error: AccountWriteKeyMissing | AccountWriteRefused) =>
  Effect.logError("Account write configuration failed").pipe(
    Effect.annotateLogs({ operation, error: error._tag }),
    Effect.andThen(AccountWriteConfigurationFailed.make({})),
  );

const updateFailed =
  (operation: AccountWriteOperation) =>
  (error: AuthAccountUpdateFailed | RpcClientError.RpcClientError | Cause.TimeoutError) =>
    Effect.logWarning("Account update failed").pipe(
      Effect.annotateLogs({ operation, error: error._tag }),
      Effect.andThen(AccountUpdateFailed.make({})),
    );

/** The plain-text binding that records an account that cannot be onboarded. Without it, its write retries. */
export const ACCOUNT_RESOLUTION = "ACCOUNT_RESOLUTION";

/**
 * Read once in the Onboarding Worker's init. At plan, Alchemy would bind any Config the init reads from the deploying
 * shell (alchemy src/Platform.ts:573-578), so the read waits for the runtime. A missing or invalid value retries.
 */
export const readAccountResolution = Effect.gen(function* () {
  const alchemyPhase = yield* Alchemy.ALCHEMY_PHASE;

  if (alchemyPhase === "plan") {
    return "retry" as const;
  }

  return yield* Config.schema(AccountResolution, ACCOUNT_RESOLUTION).pipe(
    Config.withDefault<AccountResolution>("retry"),
    Effect.catchTag("ConfigError", () =>
      Effect.logWarning("Account resolution setting invalid").pipe(Effect.as<AccountResolution>("retry")),
    ),
  );
});

const notWritable = Effect.fnUntraced(function* (
  resolution: AccountResolution,
  reason: AccountNotOnboardable["reason"],
) {
  yield* Effect.logWarning("Account not writable").pipe(
    Effect.annotateLogs({ operation: "MarkOnboarded", reason, resolution }),
  );

  if (resolution === "record") {
    return yield* AccountNotWritable.make({ reason });
  }

  return yield* AccountUpdateFailed.make({});
});

/** Builds one client per call, in the caller's scope, over the binding the Worker made once at init. */
export const accountWriteClient = Effect.fnUntraced(function* (
  auth: AuthWorkerRpc,
  accountWriteKey: Option.Option<Redacted.Redacted>,
) {
  if (Option.isNone(accountWriteKey)) {
    return yield* AccountWriteKeyMissing.make({});
  }

  const client = yield* makeCloudflareNativeRpcClient(AccountWriteRpcs, (request) =>
    auth.call(request).pipe(Effect.mapError(() => authWorkerUnreachable)),
  );

  return { client, key: accountWriteKey.value };
});

export const makeAccountStatus = Effect.fnUntraced(function* <R, E, RKey>(
  bindAuthWorker: Effect.Effect<AuthWorkerRpc, never, R>,
  accountWriteKeyConfig: Effect.Effect<Option.Option<Redacted.Redacted>, E, RKey>,
  accountResolution: AccountResolution,
) {
  const auth = yield* bindAuthWorker;
  const accountWriteKey = yield* accountWriteKeyConfig;
  const accountWrites = accountWriteClient(auth, accountWriteKey);

  const markOnboarded = Effect.fn("AccountStatus.markOnboarded")(
    function* ({ userId }: { readonly userId: UserId }) {
      const { client, key } = yield* accountWrites;

      return yield* client.MarkOnboarded({ userId, accountWriteKey: key });
    },
    Effect.scoped,
    Effect.timeout(authWorkerDeadline),
    Effect.catchTags({
      AccountNotOnboardable: ({ reason }) => notWritable(accountResolution, reason),
      AccountWriteKeyMissing: misconfigured("MarkOnboarded"),
      AccountWriteRefused: misconfigured("MarkOnboarded"),
      AccountUpdateFailed: updateFailed("MarkOnboarded"),
      RpcClientError: updateFailed("MarkOnboarded"),
      TimeoutError: updateFailed("MarkOnboarded"),
    }),
  );

  const deleteAuthUser = Effect.fn("AccountStatus.deleteAuthUser")(
    function* ({ userId }: { readonly userId: UserId }) {
      const { client, key } = yield* accountWrites;

      yield* client.DeleteAuthUser({ userId, accountWriteKey: key });
    },
    Effect.scoped,
    Effect.timeout(authWorkerDeadline),
    Effect.catchTags({
      AccountNotDeletable: () => Effect.fail(AccountNotDeletable.make({})),
      AccountWriteKeyMissing: misconfigured("DeleteAuthUser"),
      AccountWriteRefused: misconfigured("DeleteAuthUser"),
      AccountUpdateFailed: updateFailed("DeleteAuthUser"),
      RpcClientError: updateFailed("DeleteAuthUser"),
      TimeoutError: updateFailed("DeleteAuthUser"),
    }),
  );

  return { markOnboarded, deleteAuthUser };
});

export const accountStatusLive = (accountResolution: AccountResolution) =>
  AccountStatus.toLayer(
    makeAccountStatus(Cloudflare.Workers.bindWorker(AuthWorker), readAccountWriteKey, accountResolution),
  );
