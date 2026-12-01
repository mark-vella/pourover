import * as Effect from "effect/Effect";

import { CurrentActor } from "../CurrentActor.context.ts";
import { OnboardingForbidden } from "../OnboardingForbidden.rejection.ts";
import type { UserId } from "../UserId.ts";

export const ownWorkflow = (id: UserId) =>
  Effect.flatMap(Effect.service(CurrentActor), (actor) =>
    actor.role === "client" && actor.userId === id ? Effect.void : Effect.fail(OnboardingForbidden.make({})),
  );
