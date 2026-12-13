import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { AccountDeletionRequested } from "./DeleteAccount.command.ts";
import { MaintenanceCommandId } from "./MaintenanceCommandId.middleware.ts";
import { MaintenanceDeletionGate } from "./MaintenanceDeletionGate.middleware.ts";
import { MaintenanceDeletionRefused } from "./MaintenanceDeletionRefused.rejection.ts";
import { MaintenanceRequestId } from "./MaintenanceRequestId.ts";

export const DeletionOutcome = Schema.Literals(["deleted", "already-deleted"]);

export class DeleteClientAccount extends Domain.Command(
  "DeleteClientAccount",
  {
    target: UserId,
    input: { requestId: MaintenanceRequestId },
    // The last middleware runs first (effect src/rpc/RpcServer.ts:622-629): MaintenanceCommandId before the gate.
    middleware: [MaintenanceDeletionGate, MaintenanceCommandId],
    events: [AccountDeletionRequested],
    rejects: [MaintenanceDeletionRefused],
    reply: { outcome: DeletionOutcome, requestedAt: Schema.DateTimeUtc },
  },
  {
    description:
      "The owner deletes a client's account on a request from outside the app: records the client's own AccountDeletionRequested in any state but Deleted, where it records nothing, so the same erase and auth delete follow, and is refused with MaintenanceDeletionRefused unless the owner's deletion surface sends it.",
  },
) {}
