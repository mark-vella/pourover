import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";

import { ClientOnboarding } from "@pourover/onboarding/Client/ClientOnboarding.aggregate";
import { toProgress } from "@pourover/onboarding/Client/ClientOnboardingState";

import { OnboardingApi } from "../../../../service/onboardingApi.ts";
import { OnboardingBlock } from "./block.ts";
import { Message } from "./message.ts";
import { type Model, Problem, Workflow } from "./model.ts";
import { toWatchProblem } from "./problem.ts";

export const subscriptions = OnboardingBlock.makeSubscriptions(() => ({
  progress: OnboardingApi.ClientProgress.watch({
    name: "WatchClientProgress",
    messages: [Message.ReceivedProgress, Message.ReceivedDeletion, Message.FailedWatchProgress],
    key: ({ userId }: Model) => userId,
    isEnabled: ({ workflow }: Model) => !Workflow.guards.Failed(workflow),
    toMessage: ({ state }) =>
      Option.match(state, {
        onNone: () => Message.ReceivedProgress({ progress: toProgress(ClientOnboarding.definition.initial) }),
        onSome: (shown) =>
          Predicate.isTagged(shown, "Deleted")
            ? Message.ReceivedDeletion()
            : Message.ReceivedProgress({ progress: toProgress(shown) }),
      }),
    onFailure: (error) => Message.FailedWatchProgress({ problem: toWatchProblem(error) }),
    onDefect: () => Message.FailedWatchProgress({ problem: Problem.Unavailable() }),
  }),
}));
