import * as Schema from "effect/Schema";
import * as UiSchema from "effect/ui/UiSchema";

import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { Progress } from "@pourover/onboarding/Progress";

import { LoggedInRoute } from "../../routes.ts";
import { Intent, Problem } from "./model.ts";

/** Tagged union of messages handled by the onboarding page update loop. */
export type OnboardingPageMessage = typeof OnboardingPageMessage.Type;

/** Schema for messages handled by the onboarding page update loop. */
export const OnboardingPageMessage = UiSchema.TaggedEnum({
  ReceivedProgress: { progress: Progress },
  FailedWatchProgress: { problem: Problem },
  ReceivedDeletion: {},
  FailedStartOnboarding: { problem: Problem },
  ClickedRetry: {},
  ChangedDisplayName: { value: Schema.String },
  ChangedCountryCode: { value: Schema.String },
  SubmittedProfileForm: {},
  ClickedAcceptTerms: {},
  ClickedSubmit: {},
  SucceededStep: {},
  FailedStep: { intent: Intent, problem: Problem, commandId: ClientCommandId },
  SucceededStopReminders: { progress: Progress },
  FailedStopReminders: { problem: Problem },
  ClickedRetryStopReminders: {},
  ChangedRoute: { route: LoggedInRoute },
});

/** Tagged union of parent-visible events emitted by the onboarding page. */
export type OnboardingPageEvents = typeof OnboardingPageEvents.Type;

/** Schema for parent-visible events emitted by the onboarding page. */
export const OnboardingPageEvents = UiSchema.TaggedEnum({
  LostSession: {},
  DeletedAccount: {},
});
