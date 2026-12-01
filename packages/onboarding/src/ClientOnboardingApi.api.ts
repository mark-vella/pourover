import * as Domain from "@alchemy.run/domain";

import { Onboarding } from "./Onboarding.model.ts";

export class ClientOnboardingApi extends Domain.Api(
  "ClientOnboardingApi",
  {
    model: Onboarding,
    commands: ["StartOnboarding", "SaveProfile", "AcceptTerms", "Submit", "StopReminders", "DeleteAccount"],
    views: ["ClientProgress"],
    streams: [],
    queries: [],
  },
  {
    description:
      "A signed-in client's own onboarding: its steps, stopping reminders, deleting the account, and its progress.",
  },
) {}
