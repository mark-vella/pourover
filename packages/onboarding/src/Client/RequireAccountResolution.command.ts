import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { AccountUnwritableReason } from "../AccountStatus.external.ts";
import { UserId } from "../UserId.ts";
import { AccountResolutionDisabled } from "./AccountResolutionDisabled.rejection.ts";
import { AccountResolutionGate } from "./AccountResolutionGate.middleware.ts";
import { AccountWriteAttempt } from "./AccountWriteOutcome.ts";

/** Event recording that the auth account could not be marked onboarded and now awaits resolution, opening a case if none is open. */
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

/** Command that moves a pending account write attempt into resolution required when authorized to record resolutions. */
export class RequireAccountResolution extends Domain.Command(
  "RequireAccountResolution",
  {
    input: { userId: UserId, attempt: AccountWriteAttempt, reason: AccountUnwritableReason },
    middleware: [AccountResolutionGate],
    events: [AccountResolutionRequired],
    rejects: [AccountResolutionDisabled],
  },
  {
    description:
      "Records AccountResolutionRequired, that the account cannot be marked onboarded for `attempt`, while that attempt is pending, nothing otherwise, and is refused with AccountResolutionDisabled unless the sender's authority is record.",
  },
) {}
