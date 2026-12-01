import * as Domain from "@alchemy.run/domain";

import { Onboarding } from "./Onboarding.model.ts";

export const CLIENT_MAINTENANCE_DELETION_PATH = "/maintenance/client-account-deletion";

export class ClientMaintenanceDeletionApi extends Domain.Api(
  "ClientMaintenanceDeletionApi",
  {
    model: Onboarding,
    commands: ["DeleteClientAccount"],
    views: [],
    streams: [],
    queries: [],
  },
  { description: "The owner's deletion of a client's account on a request from outside the app." },
) {}
