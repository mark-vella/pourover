import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { AccountCaseSeq } from "./AccountCase.ts";

/** Scheduled review stage for an open account resolution case. */
export type AccountCaseReviewStage = typeof AccountCaseReviewStage.Type;

/** Schema for the scheduled review stages of an open account resolution case. */
export const AccountCaseReviewStage = Schema.Literals(["review", "final-notice"]);

/** Event recording that an open account case reached its scheduled review or final-notice stage. */
export class AccountCaseReviewDue extends Domain.Event(
  "AccountCaseReviewDue",
  {
    stage: AccountCaseReviewStage,
    openedSeq: AccountCaseSeq,
    openedAt: Schema.DateTimeUtc,
  },
  { description: "The open account case reached its `stage` review." },
) {}

/** Command that emits AccountCaseReviewDue for `stage` while the case opened at `openedSeq` remains open. */
export class ReviewAccountCase extends Domain.Command(
  "ReviewAccountCase",
  {
    input: { userId: UserId, stage: AccountCaseReviewStage, openedSeq: AccountCaseSeq },
    events: [AccountCaseReviewDue],
  },
  {
    description:
      "Records AccountCaseReviewDue for `stage` while the account case opened at `openedSeq` is still open, and nothing otherwise.",
  },
) {}
