import * as Domain from "@alchemy.run/domain";

import { Onboarding } from "./Onboarding.model.ts";

export const CLIENT_MAINTENANCE_PATH = "/maintenance/client-account-resolution";

export class ClientMaintenanceApi extends Domain.Api(
  "ClientMaintenanceApi",
  {
    model: Onboarding,
    commands: ["ResolveAccountResolution"],
    views: [],
    streams: [],
    queries: [],
  },
  { description: "The owner's retry or abandonment of an account write that requires resolution." },
) {}
