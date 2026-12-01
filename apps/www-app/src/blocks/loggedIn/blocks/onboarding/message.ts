import * as Schema from "effect/Schema";
import { defineMessageUnion } from "foldkit/message";

import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { Progress } from "@pourover/onboarding/Progress";

import { Intent, Problem } from "./model.ts";

export const Message = defineMessageUnion({
  ReceivedProgress: { progress: Progress },
  FailedWatchProgress: { problem: Problem },
  ReceivedDeletion: {},
  SucceededStartOnboarding: {},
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
  InformedOfStopRemindersLink: {},
  InformedOfWatchRestart: {},
  CompletedFocusScreenHeading: {},
});
