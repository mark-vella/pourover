import * as Domain from "@alchemy.run/domain";

import { OnboardingForbidden } from "../OnboardingForbidden.rejection.ts";
import { Profile } from "../Profile.ts";
import { ProfileInput } from "../ProfileInput.ts";
import { Progress } from "../Progress.ts";
import { Session } from "../Session.middleware.ts";
import { StepNotAllowed } from "../StepNotAllowed.rejection.ts";
import { UserId } from "../UserId.ts";
import { OnboardingResumed } from "./OnboardingResumed.event.ts";

export class ProfileSaved extends Domain.Event(
  "ProfileSaved",
  { profile: Profile },
  { description: "The client saved this profile." },
) {}

export class SaveProfile extends Domain.Command(
  "SaveProfile",
  {
    target: UserId,
    middleware: [Session],
    input: { profile: ProfileInput },
    events: [ProfileSaved, OnboardingResumed],
    rejects: [OnboardingForbidden, StepNotAllowed],
    reply: Progress.fields,
  },
  {
    description:
      "Saves the client's own profile: records ProfileSaved unless it equals the saved one, and is refused with StepNotAllowed once submitted, expired or deleted; on a churned workflow it first records OnboardingResumed, even for an equal profile.",
  },
) {}
