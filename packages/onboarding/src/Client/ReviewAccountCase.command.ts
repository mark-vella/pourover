import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { AccountCaseSeq } from "./AccountCase.ts";

export const AccountCaseReviewStage = Schema.Literals(["review", "final-notice"]);

export type AccountCaseReviewStage = typeof AccountCaseReviewStage.Type;

export class AccountCaseReviewDue extends Domain.Event(
  "AccountCaseReviewDue",
  {
    stage: AccountCaseReviewStage,
    openedSeq: AccountCaseSeq,
    openedAt: Schema.DateTimeUtc,
  },
  { description: "The open account case reached its `stage` review." },
) {}

export class ReviewAccountCase extends Domain.Command(
  "ReviewAccountCase",
  {
    target: UserId,
    input: { stage: AccountCaseReviewStage, openedSeq: AccountCaseSeq },
    events: [AccountCaseReviewDue],
  },
  {
    description:
      "Records AccountCaseReviewDue for `stage` while the account case opened at `openedSeq` is still open, and nothing otherwise.",
  },
) {}
