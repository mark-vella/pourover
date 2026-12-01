import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

export class OnboardingResumed extends Domain.Event(
  "OnboardingResumed",
  { at: Schema.DateTimeUtc },
  { description: "A churned workflow resumed at the step it left, with a new reminder generation." },
) {}
