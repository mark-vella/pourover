import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Stream from "effect/Stream";

import { ClientOnboarding } from "@pourover/onboarding/Client/ClientOnboarding.aggregate";
import { type ClientOnboardingState, toProgress } from "@pourover/onboarding/Client/ClientOnboardingState";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import type { UserId } from "@pourover/onboarding/UserId";

import { OnboardingPageMessage } from "./message.ts";
import { Problem } from "./model.ts";
import { toWatchProblem } from "./problem.ts";

const READ = "ClientProgress";

const toMessage = (maybeState: Option.Option<ClientOnboardingState>): OnboardingPageMessage =>
  Option.match(maybeState, {
    onNone: () => OnboardingPageMessage.ReceivedProgress({ progress: toProgress(ClientOnboarding.definition.initial) }),
    onSome: (state) =>
      Predicate.isTagged(state, "Deleted")
        ? OnboardingPageMessage.ReceivedDeletion()
        : OnboardingPageMessage.ReceivedProgress({ progress: toProgress(state) }),
  });

/**
 * Watches the user's `ClientProgress` View as onboarding page messages, logging any frame decode defect with its Cause
 * before reporting the watch as unavailable.
 */
export const watchClientProgress = (userId: UserId) =>
  ClientOnboardingApi.Client.pipe(
    Effect.map((client) =>
      client.ClientProgress.watch(userId).pipe(
        Stream.map((frame) => toMessage(Option.fromNullishOr(frame.state))),
        Stream.catchCause((cause) => {
          if (Cause.hasDies(cause)) {
            return Stream.fromEffect(
              Effect.logError("Domain watch defect", cause).pipe(
                Effect.annotateLogs({ read: READ }),
                Effect.as(OnboardingPageMessage.FailedWatchProgress({ problem: Problem.Unavailable() })),
              ),
            );
          }

          return Option.match(Cause.findErrorOption(cause), {
            onNone: () => Stream.failCause(cause),
            onSome: (error) =>
              Stream.succeed(OnboardingPageMessage.FailedWatchProgress({ problem: toWatchProblem(error) })),
          });
        }),
        Stream.orDie,
      ),
    ),
    Stream.unwrap,
  );
