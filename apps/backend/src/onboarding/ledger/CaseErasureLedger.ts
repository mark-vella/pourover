import type * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcClientError from "effect/rpc/RpcClientError";
import type * as RpcMessage from "effect/rpc/RpcMessage";
import * as Schema from "effect/Schema";

import type { CaseErasureRequest } from "@pourover/onboarding/Client/CaseStore.external";
import type { UserId } from "@pourover/onboarding/UserId";

// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- This factory builds a transport client, not an Effect service implementation.
import { makeCloudflareNativeRpcClient } from "../../rpc/CloudflareNativeRpcClient.ts";
import { CaseErasureLedgerObject } from "./binding.ts";
import { type CaseErasureEntry, CaseErasureLedgerRpcs, type LedgerStorageFailed } from "./CaseErasureLedgerRpcs.ts";
import { caseErasureLedgerObject, ledgerRetention } from "./durable.ts";

export class CaseErasureLedgerUnavailable extends Schema.TaggedError<
  CaseErasureLedgerUnavailable,
  { readonly brand: unique symbol }
>()("CaseErasureLedgerUnavailable", {}) {}

export type CaseErasureLedgerService = {
  /** Succeeds with the entry as stored, stamped with this record's time. */
  readonly record: (erasure: CaseErasureRequest) => Effect.Effect<CaseErasureEntry, CaseErasureLedgerUnavailable>;
  readonly entries: (input: {
    readonly userId: UserId;
  }) => Effect.Effect<ReadonlyArray<CaseErasureEntry>, CaseErasureLedgerUnavailable>;
};

export type CaseErasureLedgerCall = (
  userId: UserId,
  request: RpcMessage.RequestEncoded,
) => Effect.Effect<ReadonlyArray<RpcMessage.FromServerEncoded>, RpcClientError.RpcClientError>;

const ledgerUnreachable = RpcClientError.RpcClientError.make({
  reason: RpcClientError.RpcClientDefect.make({ message: "Case erasure ledger unreachable", cause: null }),
});

const ledgerCallDeadline = "4 seconds";

type LedgerCallFailure = LedgerStorageFailed | RpcClientError.RpcClientError | Cause.TimeoutError;

const unavailable = <A, R>(
  effect: Effect.Effect<A, LedgerCallFailure, R>,
  operation: "RecordErasure" | "ListErasures",
  userId: UserId,
) =>
  effect.pipe(
    Effect.tapError((error) =>
      Effect.logWarning("Case erasure ledger call failed").pipe(
        Effect.annotateLogs({ operation, userId, error: error._tag }),
      ),
    ),
    Effect.mapError(() => CaseErasureLedgerUnavailable.make({})),
  );

const euLedger = Effect.map(
  CaseErasureLedgerObject,
  (ledgers): CaseErasureLedgerCall =>
    (userId, request) =>
      ledgers
        .jurisdiction("eu")
        .getByName(userId)
        .call(request)
        .pipe(Effect.mapError(() => ledgerUnreachable)),
);

export class CaseErasureLedger extends Context.Service<CaseErasureLedger, CaseErasureLedgerService>()(
  "@pourover/backend/onboarding/ledger/CaseErasureLedger",
) {
  static readonly make = Effect.fnUntraced(function* <R>(bindLedger: Effect.Effect<CaseErasureLedgerCall, never, R>) {
    const callLedger = yield* bindLedger;

    const client = (userId: UserId) =>
      makeCloudflareNativeRpcClient(CaseErasureLedgerRpcs, (request) => callLedger(userId, request));

    const record = Effect.fn("CaseErasureLedger.record")(
      function* (erasure: CaseErasureRequest) {
        const ledger = yield* client(erasure.userId);

        return yield* ledger.RecordErasure(erasure);
      },
      Effect.scoped,
      Effect.timeout(ledgerCallDeadline),
      (effect, erasure) => unavailable(effect, "RecordErasure", erasure.userId),
    );

    const entries = Effect.fn("CaseErasureLedger.entries")(
      function* ({ userId }: { readonly userId: UserId }) {
        const ledger = yield* client(userId);

        return yield* ledger.ListErasures();
      },
      Effect.scoped,
      Effect.timeout(ledgerCallDeadline),
      (effect, { userId }) => unavailable(effect, "ListErasures", userId),
    );

    return { record, entries } satisfies CaseErasureLedgerService;
  });

  static readonly layerWithRetention = (retention: Duration.Duration) =>
    Layer.effect(this, this.make(euLedger)).pipe(Layer.provide(caseErasureLedgerObject(retention)));

  static readonly layer = this.layerWithRetention(ledgerRetention);
}
