import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { ErasedThrough } from "./AccountCase.ts";
import { CaseReapplyGate } from "./CaseReapplyGate.middleware.ts";
import { CaseReapplyRefused } from "./CaseReapplyRefused.rejection.ts";
import { WorkflowExpired } from "./ExpireWorkflow.command.ts";

/** Command that re-expires a restored workflow at or before `through` from its ledger row, ignoring newer generations; internal to owner reapply and on no Api. */
export class ExpireRestoredWorkflow extends Domain.Command(
  "ExpireRestoredWorkflow",
  {
    input: { userId: UserId, through: ErasedThrough },
    middleware: [CaseReapplyGate],
    events: [WorkflowExpired],
    rejects: [CaseReapplyRefused],
  },
  {
    description:
      "Expires an incomplete or churned workflow restored behind the erased workflow expiry at `through`, so CaseErasure erases it again: records WorkflowExpired under its own generation while that generation is at or before `through`, nothing otherwise, and is refused with CaseReapplyRefused unless the owner's reapply sends it.",
  },
) {}
