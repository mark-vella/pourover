import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { AccountCaseSeq, ErasedThrough } from "./AccountCase.ts";
import { Generation } from "./Generation.ts";

/** Mode describing whether an erased account case expired unresolved or after onboarding completed. */
export type CaseErasureMode = typeof CaseErasureMode.Type;

/** Schema for whether an erased account case expired unresolved or after onboarding completed. */
export const CaseErasureMode = Schema.Literals(["unresolved", "resolved"]);

const erasure = { userId: UserId, through: ErasedThrough };

const deletionErasure = { ...erasure, requestedAt: Schema.DateTimeUtc };

const churnErasure = { ...erasure, generation: Generation };

const caseErasure = {
  ...erasure,
  openedSeq: AccountCaseSeq,
  openedAt: Schema.DateTimeUtc,
  mode: CaseErasureMode,
};

/**
 * Request describing one erase of a client's history: an expired account case, a deleted account or an expired
 * workflow.
 */
export type CaseErasureRequest = typeof CaseErasureRequest.Type;

/**
 * Schema for one erase of a client's history: an expired account case, a deleted account or an expired workflow. A
 * case is encoded without its `_tag`, so a request without one is a case.
 */
export const CaseErasureRequest = Schema.Union([
  // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- wire contract: a case row is encoded without its `_tag` (Schema.tagDefaultOmit), so ledger rows stored before the kinds still decode as cases; Schema.TaggedStruct would always encode the tag
  Schema.Struct({ _tag: Schema.tagDefaultOmit("Case"), ...caseErasure }),
  Schema.TaggedStruct("Deletion", deletionErasure),
  Schema.TaggedStruct("Churn", churnErasure),
]).pipe(Schema.toTaggedUnion("_tag"));

/** Schema for a non-negative integer count of erased rows or stream versions. */
export const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** Row counts deleted by one erase from the workflow and every other policy's inbox. */
export type ErasureCounts = typeof ErasureCounts.Type;

/** Schema for what one erase deleted from the workflow and from every other policy's inbox. */
export const ErasureCounts = Schema.Struct({
  events: Count,
  receipts: Count,
  outbox: Count,
  scheduled: Count,
  inbox: Count,
});

/** Outcome of an erase request: either deleted row counts or that the stored workflow is behind. */
export type CaseErasureResult = typeof CaseErasureResult.Type;

/** Schema for the outcome of a CaseStore erase operation. */
export const CaseErasureResult = Schema.TaggedUnion({
  Erased: { counts: ErasureCounts },
  /** The stored workflow is older than the erase asks for, so nothing was erased. */
  Behind: { version: Count },
});

/** The case may be erased if tried again later. */
export class CaseStoreUnavailable extends Schema.TaggedError<CaseStoreUnavailable, { readonly brand: unique symbol }>()(
  "CaseStoreUnavailable",
  {},
) {}

/**
 * Where a client's onboarding history is stored. `erase` deletes the history of one expired case through its
 * `AccountCaseExpired` event, with the case's timers. `eraseDeletion` deletes a deleted account's history through its
 * `AccountDeletionRequested` event, with every scheduled job. `eraseChurn` deletes an expired workflow's history through
 * its `WorkflowExpired` event and cancels no job. Each drops every other policy's undelivered rows through the same
 * event. Domain types every External System operation as requiring its RuntimeContext, which the host provides
 * (@alchemy.run/domain src/ExternalSystem.ts:230-239).
 *
 * @effect-expect-leaking RuntimeContext
 */
export class CaseStore extends Domain.ExternalSystem(
  "CaseStore",
  {
    erase: {
      args: caseErasure,
      success: CaseErasureResult,
      error: CaseStoreUnavailable,
    },
    eraseDeletion: {
      args: deletionErasure,
      success: CaseErasureResult,
      error: CaseStoreUnavailable,
    },
    eraseChurn: {
      args: churnErasure,
      success: CaseErasureResult,
      error: CaseStoreUnavailable,
    },
  },
  {
    description:
      "Where a client's onboarding history is stored and erased: through an expired case, a deleted account or an expired workflow.",
  },
) {}
