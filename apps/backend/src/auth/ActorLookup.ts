import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcClientError from "effect/rpc/RpcClientError";
import type * as RpcMessage from "effect/rpc/RpcMessage";

import * as Cloudflare from "@alchemy.run/cloudflare";

import { AuthRpcs, type SessionLookupFailed } from "@pourover/auth/AuthRpcs";
import type { Actor } from "@pourover/auth/Identity";

// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- This factory builds a transport client, not an Effect service implementation.
import { makeCloudflareNativeRpcClient } from "../rpc/CloudflareNativeRpcClient.ts";
import { AuthWorker } from "./binding.ts";

// Alchemy types the stub with the Worker's infallible `call`, but fails it with `RpcCallError` when the binding is missing or rejects.
export type AuthWorkerRpc = {
  readonly call: (
    request: RpcMessage.RequestEncoded,
  ) => Effect.Effect<ReadonlyArray<RpcMessage.FromServerEncoded>, Cloudflare.Workers.RpcCallError>;
};

export type ActorLookupService = {
  /** Succeeds with `null` when the cookie carries no session. */
  readonly getActor: (input: {
    readonly cookie: string;
  }) => Effect.Effect<Actor | null, SessionLookupFailed | RpcClientError.RpcClientError>;
};

/**
 * How long a Worker waits for any one call to the auth Worker. Inside the browser's 20-second call deadline, so a
 * slow auth Worker fails the request rather than hold it open.
 */
export const authWorkerDeadline = Duration.seconds(4);

export const authWorkerUnreachable = RpcClientError.RpcClientError.make({
  reason: RpcClientError.RpcClientDefect.make({ message: "Auth Worker unreachable", cause: null }),
});

const authWorkerTimedOut = RpcClientError.RpcClientError.make({
  reason: RpcClientError.RpcClientDefect.make({ message: "Auth Worker did not answer in time", cause: null }),
});

export class ActorLookup extends Context.Service<ActorLookup, ActorLookupService>()(
  "@pourover/backend/auth/ActorLookup",
) {
  static readonly make = Effect.fnUntraced(function* <R>(bindAuthWorker: Effect.Effect<AuthWorkerRpc, never, R>) {
    const auth = yield* bindAuthWorker;

    const getActor = ({ cookie }: { readonly cookie: string }) =>
      makeCloudflareNativeRpcClient(AuthRpcs, (request) =>
        auth.call(request).pipe(Effect.mapError(() => authWorkerUnreachable)),
      ).pipe(
        Effect.flatMap((client) => client.GetActor({ cookie })),
        Effect.scoped,
        Effect.timeout(authWorkerDeadline),
        Effect.tapError((error) =>
          Effect.logWarning("Actor lookup failed").pipe(
            Effect.annotateLogs({ operation: "GetActor", error: error._tag }),
          ),
        ),
        // Logged as TimeoutError above, then a transport failure like an unreachable Worker, which every caller maps.
        Effect.catchTag("TimeoutError", () => Effect.fail(authWorkerTimedOut)),
      );

    return { getActor } satisfies ActorLookupService;
  });

  static readonly layerWith = <R>(bindAuthWorker: Effect.Effect<AuthWorkerRpc, never, R>) =>
    Layer.effect(this, this.make(bindAuthWorker));

  static readonly layer = this.layerWith(Cloudflare.Workers.bindWorker(AuthWorker));
}
