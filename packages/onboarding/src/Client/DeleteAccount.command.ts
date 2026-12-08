import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { OnboardingForbidden } from "../OnboardingForbidden.rejection.ts";
import { Progress } from "../Progress.ts";
import { Session } from "../Session.middleware.ts";
import { UserId } from "../UserId.ts";
import { ReauthenticationRequired } from "./ReauthenticationRequired.rejection.ts";

export class AccountDeletionRequested extends Domain.Event(
  "AccountDeletionRequested",
  { at: Schema.DateTimeUtc },
  {
    description:
      "The account's deletion was requested, so its onboarding history is erased next, then its auth user when that user is a client.",
  },
) {}

export class DeleteAccount extends Domain.Command(
  "DeleteAccount",
  {
    input: { userId: UserId },
    middleware: [Session],
    events: [AccountDeletionRequested],
    rejects: [OnboardingForbidden, ReauthenticationRequired],
    reply: Progress.fields,
  },
  {
    description:
      "Deletes the client's own account: records nothing when it is already deleted; otherwise records AccountDeletionRequested when the session signed in within the last 10 minutes, and is refused with ReauthenticationRequired when the session records no such sign-in.",
  },
) {}
