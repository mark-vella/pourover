import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { ErasedThrough } from "./AccountCase.ts";
import { CaseReapplyGate } from "./CaseReapplyGate.middleware.ts";
import { CaseReapplyRefused } from "./CaseReapplyRefused.rejection.ts";
import { WorkflowExpired } from "./ExpireWorkflow.command.ts";

/**
 * Expires, under its own generation, an incomplete or churned workflow restored behind the erased workflow expiry at
 * `through`, so CaseErasure erases it again. A generation started after `through` is not the restored workflow, and
 * the command records nothing for it. Only the owner's reapply sends it, from that expiry's ledger row; it is on no Api.
 */
export class ExpireRestoredWorkflow extends Domain.Command(
  "ExpireRestoredWorkflow",
  {
    target: UserId,
    input: { through: ErasedThrough },
    middleware: [CaseReapplyGate],
    events: [WorkflowExpired],
    rejects: [CaseReapplyRefused],
  },
  {
    description:
      "Expires an incomplete or churned workflow restored behind the erased workflow expiry at `through`, so CaseErasure erases it again: records WorkflowExpired under its own generation while that generation is at or before `through`, nothing otherwise, and is refused with CaseReapplyRefused unless the owner's reapply sends it.",
  },
) {}
