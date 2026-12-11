import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { AccountResolutionDisabled } from "./AccountResolutionDisabled.rejection.ts";
import { AccountResolutionGate } from "./AccountResolutionGate.middleware.ts";
import { AccountResolutionRequestId, AccountWriteAttempt } from "./AccountWriteOutcome.ts";

/** Event recording that an account write awaiting resolution will no longer be retried. */
export class AccountWriteAbandoned extends Domain.Event(
  "AccountWriteAbandoned",
  {
    at: Schema.DateTimeUtc,
    attempt: AccountWriteAttempt,
    requestId: AccountResolutionRequestId,
  },
  { description: "The account write of `attempt`, which required resolution, is no longer tried." },
) {}

/** Command that abandons an account write awaiting resolution while its case remains open. */
export class AbandonAccountResolution extends Domain.Command(
  "AbandonAccountResolution",
  {
    input: { userId: UserId, attempt: AccountWriteAttempt, requestId: AccountResolutionRequestId },
    middleware: [AccountResolutionGate],
    events: [AccountWriteAbandoned],
    rejects: [AccountResolutionDisabled],
  },
  {
    description:
      "Stops trying the account write whose `attempt` required resolution: records AccountWriteAbandoned while that attempt awaits resolution and its case has not expired, nothing otherwise, and is refused with AccountResolutionDisabled unless the sender's authority is record.",
  },
) {}
