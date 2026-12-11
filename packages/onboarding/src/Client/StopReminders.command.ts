import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { OnboardingForbidden } from "../OnboardingForbidden.rejection.ts";
import { Progress } from "../Progress.ts";
import { Session } from "../Session.middleware.ts";
import { UserId } from "../UserId.ts";

/** Event recording that the client opted out of onboarding reminder emails. */
export class RemindersStopped extends Domain.Event(
  "RemindersStopped",
  { at: Schema.DateTimeUtc },
  { description: "The client stopped reminder mail." },
) {}

/** Command that stops onboarding reminder emails for the signed-in client while reminders remain active. */
export class StopReminders extends Domain.Command(
  "StopReminders",
  {
    input: { userId: UserId },
    middleware: [Session],
    events: [RemindersStopped],
    rejects: [OnboardingForbidden],
    reply: Progress.fields,
  },
  {
    description:
      "Stops the client's own reminder mail: records RemindersStopped while reminders are active, and nothing once they are stopped, onboarding is complete or the account is deleted.",
  },
) {}
