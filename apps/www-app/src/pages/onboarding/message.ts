import * as Schema from "effect/Schema";

import * as UiSchema from "@effect/ui/UiSchema";

import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { Progress } from "@pourover/onboarding/Progress";

import { LoggedInRoute } from "../../routes.ts";
import { Intent, Problem } from "./model.ts";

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

export type OnboardingPageMessage = typeof OnboardingPageMessage.Type;

export const OnboardingPageEvents = UiSchema.TaggedEnum({
  LostSession: {},
  DeletedAccount: {},
});

export type OnboardingPageEvents = typeof OnboardingPageEvents.Type;
