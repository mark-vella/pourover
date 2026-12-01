import * as Schema from "effect/Schema";

import { ErasedThrough } from "./Client/AccountCase.ts";
import { CaseErasureMode, Count, ErasureCounts } from "./Client/CaseStore.external.ts";
import { CLIENT_MAINTENANCE_PATH } from "./ClientMaintenanceApi.api.ts";
import { UserId } from "./UserId.ts";

export const CLIENT_MAINTENANCE_REAPPLY_PATH = `${CLIENT_MAINTENANCE_PATH}/reapply`;

/** The JSON body of a reapply request. */
export const ReapplyRequest = Schema.Struct({ target: UserId });

export const ReapplyResult = Schema.TaggedUnion({
  /**
   * The entry's rows were erased again. A workflow restored into the case's expiry was also confirmed erased, and so was
   * an `Expired` workflow whose own expiry is still stored at its seq, under that expiry's seq and outcome.
   */
  Erased: { counts: ErasureCounts },
  /**
   * The workflow was restored behind the entry, or its stored history at the entry's seq is not that entry's expiry,
   * so its case or its workflow expired again at `through`, above every seq its policies have seen. CaseErasure erases
   * through it, as for any expiry.
   */
  ReExpired: { through: ErasedThrough },
  /**
   * The workflow was restored to before its deletion, so its deletion was recorded again at `through`, above every seq
   * its policies have seen. CaseErasure erases through it and deletes the auth user, as for any deletion.
   */
  ReDeleted: { through: ErasedThrough },
  /** The workflow was restored behind the entry to `version`, before it started, so it holds nothing to erase. */
  NothingToErase: { version: Count },
  /**
   * The workflow is behind the entry, or diverged from it, in a state reapply neither expires nor erases, such as a
   * workflow completed without that case. Running reapply again answers the same until the workflow moves on.
   */
  BehindUnhandled: { version: Count, state: Schema.String },
  /**
   * An Onboarding Worker older than the deletion and workflow expiry reapply left this entry as recorded, so a restore
   * may have brought back what it erased. No current Worker answers it.
   */
  NotReapplied: {},
});

export type ReapplyResult = typeof ReapplyResult.Type;

const reapplied = { through: ErasedThrough, recordedAt: Schema.DateTimeUtc, result: ReapplyResult };

/** What the auth Worker answered when reapply deleted the deleted account's auth user again. */
export const AuthUserDeletion = Schema.Literals(["deleted", "not-deletable"]);

export type AuthUserDeletion = typeof AuthUserDeletion.Type;

const reappliedCase = {
  through: ErasedThrough,
  mode: CaseErasureMode,
  recordedAt: Schema.DateTimeUtc,
  result: ReapplyResult,
};

/**
 * One ledger entry, with the time reapply last recorded it, and what reapply did for it. A case entry is encoded without
 * its `_tag`, so an entry without one is a case. A deletion entry carries the auth Worker's answer to deleting the auth
 * user again; an older Onboarding Worker answered without it.
 */
export const ReappliedErasure = Schema.Union([
  // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- wire contract: a case entry is encoded without its `_tag` (Schema.tagDefaultOmit), so answers from older Onboarding Workers still decode as cases; Schema.TaggedStruct would always encode the tag
  Schema.Struct({ _tag: Schema.tagDefaultOmit("Case"), ...reappliedCase }),
  Schema.TaggedStruct("Deletion", { ...reapplied, authUser: Schema.optionalKey(AuthUserDeletion) }),
  Schema.TaggedStruct("Churn", reapplied),
]).pipe(Schema.toTaggedUnion("_tag"));

export type ReappliedErasure = typeof ReappliedErasure.Type;

/** The workflow's version before reapply, and after it moved past every seq its policies have seen and every entry. */
const ReapplyVersion = Schema.Struct({ before: Count, after: Count });

/**
 * The JSON body of an admitted reapply answer, one entry per ledger entry, oldest first. Empty without entries.
 * `confirmed` is the seq of an `Expired` workflow already erased through it, with no ledger entry for it, which reapply
 * confirmed erased so the client can start over.
 */
export const ReapplyAnswer = Schema.Struct({
  version: ReapplyVersion,
  reapplied: Schema.Array(ReappliedErasure),
  confirmed: Schema.optionalKey(ErasedThrough),
});

export type ReapplyAnswer = typeof ReapplyAnswer.Type;
