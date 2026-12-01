import * as Array from "effect/Array";
import { NotValidated } from "foldkit/fieldValidation";

import type { UserId } from "@pourover/onboarding/UserId";

import { StartOnboarding } from "./command.ts";
import { OnboardingComposition } from "./composition.ts";
import { Action, type Model, ReminderStop, Workflow } from "./model.ts";
import { requestStop } from "./steps.ts";

export const initModel = (userId: UserId): Model => ({
  userId,
  workflow: Workflow.Loading(),
  displayName: NotValidated({ value: "" }),
  countryCode: NotValidated({ value: "" }),
  profileShown: false,
  action: Action.Idle(),
  reminderStop: ReminderStop.NotAsked(),
});

export const init = OnboardingComposition.makeInit((userId: UserId, stopReminders: boolean) => ({
  model: initModel(userId),
  commands: [StartOnboarding({ userId })],
  steps: Array.filter([requestStop], () => stopReminders),
}));
