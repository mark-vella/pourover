import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { AccountUnwritableReason } from "../AccountStatus.external.ts";
import { UserId } from "../UserId.ts";
import { AccountResolutionDisabled } from "./AccountResolutionDisabled.rejection.ts";
import { AccountResolutionGate } from "./AccountResolutionGate.middleware.ts";
import { AccountWriteAttempt } from "./AccountWriteOutcome.ts";

export class AccountResolutionRequired extends Domain.Event(
  "AccountResolutionRequired",
  {
    at: Schema.DateTimeUtc,
    attempt: AccountWriteAttempt,
    reason: AccountUnwritableReason,
  },
  {
    description:
      "The account cannot be marked onboarded for `attempt`, for `reason`, so the write awaits resolution and an account case opens unless one is open.",
  },
) {}

export class RequireAccountResolution extends Domain.Command(
  "RequireAccountResolution",
  {
    target: UserId,
    input: { attempt: AccountWriteAttempt, reason: AccountUnwritableReason },
    middleware: [AccountResolutionGate],
    events: [AccountResolutionRequired],
    rejects: [AccountResolutionDisabled],
  },
  {
    description:
      "Records AccountResolutionRequired, that the account cannot be marked onboarded for `attempt`, while that attempt is pending, nothing otherwise, and is refused with AccountResolutionDisabled unless the sender's authority is record.",
  },
) {}
