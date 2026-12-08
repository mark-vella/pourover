import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { OnboardingForbidden } from "../OnboardingForbidden.rejection.ts";
import { Progress } from "../Progress.ts";
import { Session } from "../Session.middleware.ts";
import { StepNotAllowed } from "../StepNotAllowed.rejection.ts";
import { UserId } from "../UserId.ts";
import { StoredAttempt } from "./AccountWriteOutcome.ts";
import { OnboardingResumed } from "./OnboardingResumed.event.ts";

export class OnboardingSubmitted extends Domain.Event(
  "OnboardingSubmitted",
  { at: Schema.DateTimeUtc },
  { description: "The client submitted onboarding, which starts the first account write." },
) {}

export class SubmissionRepeated extends Domain.Event(
  "SubmissionRepeated",
  {
    at: Schema.DateTimeUtc,
    attempt: StoredAttempt,
  },
  { description: "The client submitted again while the account write of `attempt` was pending." },
) {}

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
