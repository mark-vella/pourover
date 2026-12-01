import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { AccountResolutionDisabled } from "./AccountResolutionDisabled.rejection.ts";
import { AccountResolutionGate } from "./AccountResolutionGate.middleware.ts";
import { AccountResolutionRequestId, AccountWriteAttempt } from "./AccountWriteOutcome.ts";

export class AccountWriteRetried extends Domain.Event(
  "AccountWriteRetried",
  {
    at: Schema.DateTimeUtc,
    attempt: AccountWriteAttempt,
    requestId: AccountResolutionRequestId,
  },
  { description: "The account write starts again as `attempt`, the one after the attempt that required resolution." },
) {}

export class RetryAccountResolution extends Domain.Command(
  "RetryAccountResolution",
  {
    target: UserId,
    input: { attempt: AccountWriteAttempt, requestId: AccountResolutionRequestId },
    middleware: [AccountResolutionGate],
    events: [AccountWriteRetried],
    rejects: [AccountResolutionDisabled],
  },
  {
    description:
      "Retries the account write whose `attempt` required resolution: records AccountWriteRetried for the next attempt while that attempt awaits resolution and its case has not expired, nothing otherwise, and is refused with AccountResolutionDisabled unless the sender's authority is record.",
  },
) {}
