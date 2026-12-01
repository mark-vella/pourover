import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { AccountCaseSeq } from "./AccountCase.ts";
import { CaseReapplyGate } from "./CaseReapplyGate.middleware.ts";
import { CaseReapplyRefused } from "./CaseReapplyRefused.rejection.ts";
import { AccountCaseExpired } from "./ExpireAccountCase.command.ts";

/**
 * Expires, as unresolved, a workflow restored to before the erased case it names opened, so CaseErasure erases it
 * again. Only the owner's reapply sends it, from that case's ledger row; it is on no Api.
 */
export class ExpireRestoredCase extends Domain.Command(
  "ExpireRestoredCase",
  {
    target: UserId,
    input: { openedSeq: AccountCaseSeq, openedAt: Schema.DateTimeUtc },
    middleware: [CaseReapplyGate],
    events: [AccountCaseExpired],
    rejects: [CaseReapplyRefused],
  },
  {
    description:
      "Expires, as unresolved, a workflow restored to before the erased case it names opened, so CaseErasure erases it again: records AccountCaseExpired while the workflow is incomplete, churned, or finishing without that case, nothing otherwise, and is refused with CaseReapplyRefused unless the owner's reapply sends it.",
  },
) {}
