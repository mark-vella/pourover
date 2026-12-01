import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as RpcClient from "effect/rpc/RpcClient";
import * as RpcClientError from "effect/rpc/RpcClientError";
import * as Schema from "effect/Schema";

import * as Cloudflare from "@alchemy.run/cloudflare";

import {
  type BackofficeForbidden,
  type BackofficeIdentity,
  BackofficeRpcs,
  type BackofficeUnauthorized,
  BackofficeUnavailable,
  type EmployeeAccount,
  type EmployeeAlreadyExists,
  EmployeeCreationUnavailable,
  type EmployeeEmail,
  type EmployeeInputInvalid,
} from "@pourover/auth/BackofficeRpcs";

import { type AuthWorkerRpc, authWorkerUnreachable } from "../auth/ActorLookup.ts";
import { AuthWorker } from "../auth/binding.ts";
// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- This factory builds a transport client, not an Effect service implementation.
import { makeCloudflareNativeRpcClient } from "../rpc/CloudflareNativeRpcClient.ts";
import { BackofficeCallDeadline } from "./BackofficeCallDeadline.ts";
import type { BackofficeCredentials } from "./BackofficeCredentials.ts";

type BackofficeRefusal = BackofficeUnauthorized | BackofficeForbidden | BackofficeUnavailable;

type EmployeeAccountRequest = BackofficeCredentials & {
  readonly name: string;
  readonly email: typeof EmployeeEmail.Type;
};

export type BackofficeAuthService = {
  readonly getIdentity: (credentials: BackofficeCredentials) => Effect.Effect<BackofficeIdentity, BackofficeRefusal>;
  readonly createEmployeeAccount: (
    request: EmployeeAccountRequest,
  ) => Effect.Effect<
    EmployeeAccount,
    BackofficeRefusal | EmployeeAlreadyExists | EmployeeInputInvalid | EmployeeCreationUnavailable
  >;
};

type Operation = "GetBackofficeIdentity" | "CreateEmployeeAccount";

type BackofficeClient = RpcClient.FromGroup<typeof BackofficeRpcs, RpcClientError.RpcClientError>;

export class BackofficeAuth extends Context.Service<BackofficeAuth, BackofficeAuthService>()(
  "@pourover/backend/backoffice/BackofficeAuth",
) {
  // A static make, because the constructor is generic in the binding's requirements, so a test can pass a stub.
  static readonly make = Effect.fnUntraced(function* <R>(bindAuthWorker: Effect.Effect<AuthWorkerRpc, never, R>) {
    const auth = yield* bindAuthWorker;
    const deadline = yield* BackofficeCallDeadline;

    const callAuth = <A, E, EUnavailable>(
      operation: Operation,
      use: (client: BackofficeClient) => Effect.Effect<A, E | RpcClientError.RpcClientError>,
      unavailable: EUnavailable,
    ): Effect.Effect<A, E | EUnavailable> =>
      makeCloudflareNativeRpcClient(BackofficeRpcs, (request) =>
        auth.call(request).pipe(Effect.mapError(() => authWorkerUnreachable)),
      ).pipe(
        Effect.flatMap(use),
        Effect.scoped,
        Effect.timeoutOrElse({
          duration: deadline,
          orElse: () =>
            Effect.logWarning("Backoffice call failed").pipe(
              Effect.annotateLogs({ operation, failure: "deadline" }),
              Effect.andThen(Effect.fail(unavailable)),
            ),
        }),
        Effect.catchIf(Schema.is(RpcClientError.RpcClientError), () =>
          Effect.logWarning("Backoffice call failed").pipe(
            Effect.annotateLogs({ operation, failure: "transport" }),
            Effect.andThen(Effect.fail(unavailable)),
          ),
        ),
      );

    const getIdentity = (credentials: BackofficeCredentials) =>
      callAuth(
        "GetBackofficeIdentity",
        (client) => client.GetBackofficeIdentity(credentials),
        BackofficeUnavailable.make({}),
      );

    const createEmployeeAccount = (request: EmployeeAccountRequest) =>
      callAuth(
        "CreateEmployeeAccount",
        (client) => client.CreateEmployeeAccount(request),
        EmployeeCreationUnavailable.make({}),
      );

    return { getIdentity, createEmployeeAccount } satisfies BackofficeAuthService;
  });

  static readonly layerWith = <R>(bindAuthWorker: Effect.Effect<AuthWorkerRpc, never, R>) =>
    Layer.effect(this, this.make(bindAuthWorker));

  static readonly layer = this.layerWith(Cloudflare.Workers.bindWorker(AuthWorker));
}
