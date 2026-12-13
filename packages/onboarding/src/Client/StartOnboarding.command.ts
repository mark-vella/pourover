import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { OnboardingForbidden } from "../OnboardingForbidden.rejection.ts";
import { Progress } from "../Progress.ts";
import { Session } from "../Session.middleware.ts";
import { UserId } from "../UserId.ts";
import { OnboardingResumed } from "./OnboardingResumed.event.ts";

/** Event recording that the client started their onboarding workflow. */
export class OnboardingStarted extends Domain.Event(
  "OnboardingStarted",
  { at: Schema.DateTimeUtc },
  { description: "The client started onboarding." },
) {}

/** Command that starts the signed-in client's onboarding workflow, or resumes it when churned. */
export class StartOnboarding extends Domain.Command(
  "StartOnboarding",
  {
    input: { userId: UserId },
    middleware: [Session],
    events: [OnboardingStarted, OnboardingResumed],
    rejects: [OnboardingForbidden],
    reply: Progress.fields,
  },
  {
    description:
      "Starts the client's own onboarding: records OnboardingStarted when it has not started, OnboardingResumed when it churned, and nothing in any other state.",
  },
) {}
