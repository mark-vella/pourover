import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { AccountWriteAbandoned } from "./AbandonAccountResolution.command.ts";
import { AccountResolutionDisabled } from "./AccountResolutionDisabled.rejection.ts";
import { AccountResolutionGate } from "./AccountResolutionGate.middleware.ts";
import { AccountResolutionRequestId, AccountWriteAttempt } from "./AccountWriteOutcome.ts";
import { MaintenanceCommandId } from "./MaintenanceCommandId.middleware.ts";
import { MaintenanceNotApplicable } from "./MaintenanceNotApplicable.rejection.ts";
import { MaintenanceRequestId } from "./MaintenanceRequestId.ts";
import { MaintenanceTargetMissing } from "./MaintenanceTargetMissing.rejection.ts";
import { AccountWriteRetried } from "./RetryAccountResolution.command.ts";

/** Schema for the single retry or abandonment transition recorded by ResolveAccountResolution; resending its commandId returns the same reply. */
export const MaintenanceDecision = Schema.TaggedUnion({
  Retried: { requestId: AccountResolutionRequestId, decidedAt: Schema.DateTimeUtc, nextAttempt: AccountWriteAttempt },
  Abandoned: { requestId: AccountResolutionRequestId, decidedAt: Schema.DateTimeUtc, attempt: AccountWriteAttempt },
});

/** Command that lets the owner's maintenance surface retry or abandon an account write awaiting resolution. */
export class ResolveAccountResolution extends Domain.Command(
  "ResolveAccountResolution",
  {
    input: {
      userId: UserId,
      action: Schema.Literals(["retry", "abandon"]),
      attempt: AccountWriteAttempt,
      requestId: MaintenanceRequestId,
    },
    // Domain runs middleware in the order written: MaintenanceCommandId refuses a foreign id before the gate runs.
    middleware: [MaintenanceCommandId, AccountResolutionGate],
    events: [AccountWriteRetried, AccountWriteAbandoned],
    rejects: [AccountResolutionDisabled, MaintenanceTargetMissing, MaintenanceNotApplicable],
    reply: { decision: MaintenanceDecision },
  },
  {
    description:
      "The owner retries or abandons the account write whose `attempt` requires resolution: records AccountWriteRetried or AccountWriteAbandoned, and is refused, in this order, with AccountResolutionDisabled unless the sender's authority is record, MaintenanceTargetMissing when the target's workflow is not started, and MaintenanceNotApplicable when that attempt does not await resolution or its case has expired.",
  },
) {}
