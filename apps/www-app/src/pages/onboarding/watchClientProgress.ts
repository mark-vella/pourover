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

/** A client who never started has no View state yet; a deleted account leaves the page for the deleted notice. */
const toMessage = (state: Option.Option<ClientOnboardingState>): OnboardingPageMessage =>
  Option.match(state, {
    onNone: () => OnboardingPageMessage.ReceivedProgress({ progress: toProgress(ClientOnboarding.definition.initial) }),
    onSome: (shown) =>
      Predicate.isTagged(shown, "Deleted")
        ? OnboardingPageMessage.ReceivedDeletion()
        : OnboardingPageMessage.ReceivedProgress({ progress: toProgress(shown) }),
  });

/**
 * Follows the user's `ClientProgress` View as page messages. A typed failure ends the watch as its problem. A defect,
 * such as a frame the page cannot decode, is logged with its Cause before it is shown as unavailable.
 */
export const watchClientProgress = (userId: UserId) =>
  ClientOnboardingApi.Client.pipe(
    Effect.map((client) =>
      client.ClientProgress.watch(userId).pipe(
        Stream.map(({ state }) => toMessage(Option.fromNullishOr(state))),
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
