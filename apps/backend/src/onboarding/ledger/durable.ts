import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import * as Cloudflare from "@alchemy.run/cloudflare";

// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- This factory builds a transport handler, not an Effect service implementation.
import { makeCloudflareNativeRpcHandler } from "../../rpc/CloudflareNativeRpcHandler.ts";
import { CaseErasureLedgerObject } from "./binding.ts";
import { CaseErasureLedgerRpcs } from "./CaseErasureLedgerRpcs.ts";
import { ledgerEntries } from "./ledgerEntries.ts";

/**
 * Cloudflare restores a SQLite-backed Durable Object to a point "within the last 30 days" (`getBookmarkForTime`,
 * https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/), so an entry outlives every restore
 * point at which its erased rows still existed.
 */
const pointInTimeRecovery = Duration.days(30);

const recoveryMargin = Duration.days(7);

export const ledgerRetention = Duration.sum(pointInTimeRecovery, recoveryMargin);

export const caseErasureLedgerObject = (retention: Duration.Duration) =>
  CaseErasureLedgerObject.make(
    Effect.gen(function* () {
      const state = yield* Cloudflare.DurableObjectState;

      const { recordErasure, listErasures, alarm } = ledgerEntries(state.raw.storage, retention);

      // oxlint-disable-next-line effecttsgo/return-effect-in-gen -- Alchemy's two-stage Durable Object form returns the instance Effect.
      return Effect.gen(function* () {
        const handlers = yield* CaseErasureLedgerRpcs.toHandlers({
          RecordErasure: recordErasure,
          ListErasures: listErasures,
        });

        const call = yield* makeCloudflareNativeRpcHandler(CaseErasureLedgerRpcs).pipe(Effect.provideContext(handlers));

        return { call, alarm };
      });
    }),
  );
