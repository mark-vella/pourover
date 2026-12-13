import * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";

import type { UserId } from "../UserId.ts";
import type { ClientOnboardingState } from "./ClientOnboardingState.ts";
import { ExpireWorkflow } from "./ExpireWorkflow.command.ts";

/** Builds the scheduled expiry job for a churned workflow, keyed by generation so a later resume supersedes it, or none when not churned. */
export const churnExpiry = (userId: UserId, state: ClientOnboardingState, expireAfterChurn: Duration.Duration) =>
  Predicate.isTagged(state, "Churned")
    ? Option.some({
        command: ExpireWorkflow.make({ userId, generation: state.resume.generation }),
        options: {
          at: DateTime.addDuration(state.churnedAt, expireAfterChurn),
          commandId: `expire:${state.resume.generation}`,
        },
      })
    : Option.none();
