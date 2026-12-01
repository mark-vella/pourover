import * as Schema from "effect/Schema";

import { AccountResolutionRequestId } from "./AccountWriteOutcome.ts";

/** The id an operator mints once for a maintenance request: a lowercase UUID v4. */
export const MaintenanceRequestId = AccountResolutionRequestId.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
).pipe(Schema.brand("MaintenanceRequestId"));

export type MaintenanceRequestId = typeof MaintenanceRequestId.Type;

export const maintenanceCommandIdOf = (requestId: MaintenanceRequestId) => `maintenance:v1:${requestId}:request`;
