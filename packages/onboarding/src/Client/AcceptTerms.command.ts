import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { OnboardingForbidden } from "../OnboardingForbidden.rejection.ts";
import { Progress } from "../Progress.ts";
import { Session } from "../Session.middleware.ts";
import { StepNotAllowed } from "../StepNotAllowed.rejection.ts";
import { UserId } from "../UserId.ts";
import { OnboardingResumed } from "./OnboardingResumed.event.ts";

/** Event recording that the client accepted onboarding terms. */
export class TermsAccepted extends Domain.Event(
  "TermsAccepted",
  { at: Schema.DateTimeUtc },
  { description: "The client accepted the terms." },
) {}

/** Command that accepts onboarding terms for the signed-in client's saved profile, resuming a churned workflow first. */
export class AcceptTerms extends Domain.Command(
  "AcceptTerms",
  {
    input: { userId: UserId },
    middleware: [Session],
    events: [TermsAccepted, OnboardingResumed],
    rejects: [OnboardingForbidden, StepNotAllowed],
    reply: Progress.fields,
  },
  {
    description:
      "Accepts the terms for the client's own saved profile: records TermsAccepted, nothing when they are already accepted, and is refused with StepNotAllowed while no profile is saved or once submitted, expired or deleted; on a churned workflow it first records OnboardingResumed unless it is refused, even when the step itself records nothing.",
  },
) {}
