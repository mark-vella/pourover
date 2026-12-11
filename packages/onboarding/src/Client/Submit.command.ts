import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { OnboardingForbidden } from "../OnboardingForbidden.rejection.ts";
import { Progress } from "../Progress.ts";
import { Session } from "../Session.middleware.ts";
import { StepNotAllowed } from "../StepNotAllowed.rejection.ts";
import { UserId } from "../UserId.ts";
import { StoredAttempt } from "./AccountWriteOutcome.ts";
import { OnboardingResumed } from "./OnboardingResumed.event.ts";

/** Event recording that the client submitted onboarding, initiating the first account write attempt. */
export class OnboardingSubmitted extends Domain.Event(
  "OnboardingSubmitted",
  { at: Schema.DateTimeUtc },
  { description: "The client submitted onboarding, which starts the first account write." },
) {}

/** Event recording a repeated submission while the current account write attempt is still pending. */
export class SubmissionRepeated extends Domain.Event(
  "SubmissionRepeated",
  {
    at: Schema.DateTimeUtc,
    attempt: StoredAttempt,
  },
  { description: "The client submitted again while the account write of `attempt` was pending." },
) {}

/** Command that submits the signed-in client's onboarding once terms are accepted, resuming a churned workflow first. */
export class Submit extends Domain.Command(
  "Submit",
  {
    input: { userId: UserId },
    middleware: [Session],
    events: [OnboardingSubmitted, SubmissionRepeated, OnboardingResumed],
    rejects: [OnboardingForbidden, StepNotAllowed],
    reply: Progress.fields,
  },
  {
    description:
      "Submits the client's own onboarding once the terms are accepted: records OnboardingSubmitted, after OnboardingResumed when the workflow churned, SubmissionRepeated while its account write is pending, nothing once that write is no longer pending or onboarding is complete, and is refused with StepNotAllowed before the terms or once expired or deleted.",
  },
) {}
