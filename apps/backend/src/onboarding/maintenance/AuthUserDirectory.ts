import type * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import type * as RpcClientError from "effect/rpc/RpcClientError";
import * as Schema from "effect/Schema";

import * as Cloudflare from "@alchemy.run/cloudflare";

import type { AccountWriteRefused, AuthUserKind, AuthUserLookupFailed, AuthUserTarget } from "@pourover/auth/AuthRpcs";
import { UserId } from "@pourover/onboarding/UserId";

import { readAccountWriteKey } from "../../auth/AccountWriteKey.ts";
import { type AuthWorkerRpc, authWorkerDeadline } from "../../auth/ActorLookup.ts";
import { AuthWorker } from "../../auth/binding.ts";
import { type AccountWriteKeyMissing, accountWriteClient } from "../AccountStatus.ts";

export class AuthUserLookupUnavailable extends Schema.TaggedError<
  AuthUserLookupUnavailable,
  { readonly brand: unique symbol }
>()("AuthUserLookupUnavailable", {}) {}

export type AuthUser = { readonly userId: UserId; readonly kind: AuthUserKind };

export type AuthUserDirectoryService = {
  /** None: no auth user holds this id or address. */
  readonly describe: (target: AuthUserTarget) => Effect.Effect<Option.Option<AuthUser>, AuthUserLookupUnavailable>;
};

const unavailable = (
  error:
    | AuthUserLookupFailed
    | AccountWriteKeyMissing
    | AccountWriteRefused
    | RpcClientError.RpcClientError
    | Cause.TimeoutError,
) =>
  Effect.logWarning("Auth user lookup unavailable").pipe(
    Effect.annotateLogs({ error: error._tag }),
    Effect.andThen(AuthUserLookupUnavailable.make({})),
  );

export class AuthUserDirectory extends Context.Service<AuthUserDirectory, AuthUserDirectoryService>()(
  "@pourover/backend/onboarding/maintenance/AuthUserDirectory",
) {
  static readonly make = Effect.fnUntraced(function* <R, E, RKey>(
    bindAuthWorker: Effect.Effect<AuthWorkerRpc, never, R>,
    accountWriteKeyConfig: Effect.Effect<Option.Option<Redacted.Redacted>, E, RKey>,
  ) {
    const auth = yield* bindAuthWorker;
    const accountWriteKey = yield* accountWriteKeyConfig;

    const describe = Effect.fn("AuthUserDirectory.describe")(
      function* (target: AuthUserTarget) {
        const { client, key } = yield* accountWriteClient(auth, accountWriteKey);
        const { userId, kind } = yield* client.DescribeAuthUser({ target, accountWriteKey: key });

        return Option.some<AuthUser>({ userId: UserId.make(userId), kind });
      },
      Effect.scoped,
      Effect.timeout(authWorkerDeadline),
      Effect.catchTags({
        AuthUserMissing: () => Effect.succeedNone,
        AuthUserLookupFailed: unavailable,
        AccountWriteKeyMissing: unavailable,
        AccountWriteRefused: unavailable,
        RpcClientError: unavailable,
        TimeoutError: unavailable,
      }),
    );

    return { describe } satisfies AuthUserDirectoryService;
  });

  static readonly layerWith = <R, E, RKey>(
    bindAuthWorker: Effect.Effect<AuthWorkerRpc, never, R>,
    accountWriteKeyConfig: Effect.Effect<Option.Option<Redacted.Redacted>, E, RKey>,
  ) => Layer.effect(this, this.make(bindAuthWorker, accountWriteKeyConfig));

  static readonly layer = this.layerWith(Cloudflare.Workers.bindWorker(AuthWorker), readAccountWriteKey);
}
