import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { CaseReapplyGate } from "./CaseReapplyGate.middleware.ts";
import { CaseReapplyRefused } from "./CaseReapplyRefused.rejection.ts";
import { AccountDeletionRequested } from "./DeleteAccount.command.ts";

/**
 * Deletes again, under the request's own time, a workflow restored to before its deletion, so CaseErasure erases it
 * and deletes the auth user again. Only the owner's reapply sends it, from that deletion's ledger row; it is on no Api.
 */
export class DeleteRestoredAccount extends Domain.Command(
  "DeleteRestoredAccount",
  {
    target: UserId,
    input: { requestedAt: Schema.DateTimeUtc },
    middleware: [CaseReapplyGate],
    events: [AccountDeletionRequested],
    rejects: [CaseReapplyRefused],
  },
  {
    description:
      "Deletes again, under the request's own time, a workflow restored to before its deletion: records AccountDeletionRequested in any state but Deleted, so CaseErasure erases it and deletes the auth user again when that user is a client, and is refused with CaseReapplyRefused unless the owner's reapply sends it.",
  },
) {}
