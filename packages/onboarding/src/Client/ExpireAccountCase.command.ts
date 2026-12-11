import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { AccountCaseSeq } from "./AccountCase.ts";

/** Event recording that an account case reached its expiry deadline, queueing history erasure next. */
export class AccountCaseExpired extends Domain.Event(
  "AccountCaseExpired",
  {
    at: Schema.DateTimeUtc,
    openedSeq: AccountCaseSeq,
    openedAt: Schema.DateTimeUtc,
    outcome: Schema.Literals(["unresolved", "resolved"]),
  },
  {
    description:
      "The account case opened at `openedSeq` expired, so the onboarding history is erased next; `outcome` is resolved when onboarding had completed.",
  },
) {}

/** Command that expires the account case opened at `openedSeq` while the workflow still holds that case. */
export class ExpireAccountCase extends Domain.Command(
  "ExpireAccountCase",
  {
    input: { userId: UserId, openedSeq: AccountCaseSeq },
    events: [AccountCaseExpired],
  },
  {
    description:
      "Expires the account case opened at `openedSeq`: records AccountCaseExpired, unresolved while onboarding is still finishing and resolved once it completed, and nothing when the workflow holds no such case.",
  },
) {}
