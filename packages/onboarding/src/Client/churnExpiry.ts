import * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";

import type { UserId } from "../UserId.ts";
import type { ClientOnboardingState } from "./ClientOnboardingState.ts";
import { ExpireWorkflow } from "./ExpireWorkflow.command.ts";

/** The expiry job of a churned workflow: `expireAfterChurn` after its churn, under `expire:<generation>`. */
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
