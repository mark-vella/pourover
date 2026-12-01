import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { StoredAttempt } from "./AccountWriteOutcome.ts";

export class OnboardingCompleted extends Domain.Event(
  "OnboardingCompleted",
  { at: Schema.DateTimeUtc },
  { description: "The account was marked onboarded, so onboarding is complete." },
) {}

export class CompleteOnboarding extends Domain.Command(
  "CompleteOnboarding",
  {
    target: UserId,
    input: { attempt: StoredAttempt },
    events: [OnboardingCompleted],
  },
  {
    description:
      "Completes onboarding after the account write of `attempt` landed: records OnboardingCompleted while that attempt is pending, and nothing otherwise.",
  },
) {}
