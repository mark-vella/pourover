import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";

export class MaintenanceCommandIdRefused extends Schema.TaggedError<
  MaintenanceCommandIdRefused,
  { readonly brand: unique symbol }
>()(
  "MaintenanceCommandIdRefused",
  {},
  {
    httpApiStatus: 403,
    description: "Returned when the maintenance request's commandId is not the one its requestId names; nothing runs.",
  },
) {}

/** Refuses a maintenance request whose `commandId` is not `maintenanceCommandIdOf` its `requestId`, before Domain looks up a receipt. */
export class MaintenanceCommandId extends RpcMiddleware.Service<MaintenanceCommandId>()(
  "Pourover/Onboarding/MaintenanceCommandId",
  { error: MaintenanceCommandIdRefused },
) {}
