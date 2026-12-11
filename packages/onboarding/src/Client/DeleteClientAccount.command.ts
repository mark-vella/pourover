import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { AccountDeletionRequested } from "./DeleteAccount.command.ts";
import { MaintenanceCommandId } from "./MaintenanceCommandId.middleware.ts";
import { MaintenanceDeletionGate } from "./MaintenanceDeletionGate.middleware.ts";
import { MaintenanceDeletionRefused } from "./MaintenanceDeletionRefused.rejection.ts";
import { MaintenanceRequestId } from "./MaintenanceRequestId.ts";

/** Schema for whether a maintenance account deletion recorded a new deletion or found the workflow already deleted. */
export const DeletionOutcome = Schema.Literals(["deleted", "already-deleted"]);

/** Command that lets the owner's maintenance surface request deletion of a client's account outside the web app. */
export class DeleteClientAccount extends Domain.Command(
  "DeleteClientAccount",
  {
    input: { userId: UserId, requestId: MaintenanceRequestId },
    // Domain runs middleware in the order written: MaintenanceCommandId refuses a foreign id before the gate runs.
    middleware: [MaintenanceCommandId, MaintenanceDeletionGate],
    events: [AccountDeletionRequested],
    rejects: [MaintenanceDeletionRefused],
    reply: { outcome: DeletionOutcome, requestedAt: Schema.DateTimeUtc },
  },
  {
    description:
      "The owner deletes a client's account on a request from outside the app: records the client's own AccountDeletionRequested in any state but Deleted, where it records nothing, so the same erase and auth delete follow, and is refused with MaintenanceDeletionRefused unless the owner's deletion surface sends it.",
  },
) {}
