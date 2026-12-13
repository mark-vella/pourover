import * as Match from "effect/Match";

import * as UiSchema from "@effect/ui/UiSchema";

import { type Progress, isErased } from "@pourover/onboarding/Progress";

import { Action, Intent, type OnboardingPageModel, Workflow } from "./model.ts";

export const Screen = UiSchema.TaggedEnum({
  Profile: {},
  Terms: {},
  Submit: {},
  Finishing: {},
  ResolutionRequired: {},
  Abandoned: {},
  Completed: {},
  Expired: {},
});

type Screen = typeof Screen.Type;

const stepScreen = (progress: Progress): Screen => {
  if (progress.profile === undefined) {
    return Screen.Profile();
  }

  if (progress.termsAcceptedAt === undefined) {
    return Screen.Terms();
  }

  return Screen.Submit();
};

const finishingScreen = (progress: Progress): Screen =>
  Match.value(progress.accountWrite ?? "pending").pipe(
    Match.when("pending", () => Screen.Finishing()),
    Match.when("resolution-required", () => Screen.ResolutionRequired()),
    Match.when("abandoned", () => Screen.Abandoned()),
    Match.exhaustive,
  );

const screenOf = (progress: Progress): Screen =>
  Match.value(progress.state).pipe(
    Match.when("not-started", () => (isErased(progress) ? Screen.Expired() : stepScreen(progress))),
    Match.whenOr("in-progress", "churned", () => stepScreen(progress)),
    Match.when("finishing", () => finishingScreen(progress)),
    Match.when("completed", () => Screen.Completed()),
    Match.exhaustive,
  );

const expectedScreen = (intent: Intent): Screen =>
  Intent.match(intent, {
    SaveProfile: () => Screen.Terms(),
    AcceptTerms: () => Screen.Submit(),
    Submit: () => Screen.Finishing(),
  });

export const shownScreen = (action: Action, progress: Progress): Screen =>
  Action.match(action, {
    Idle: () => screenOf(progress),
    Predicting: ({ intent }) => expectedScreen(intent),
    Sending: () => screenOf(progress),
    Confirming: ({ intent }) => expectedScreen(intent),
    Refused: () => screenOf(progress),
    Unconfirmed: () => screenOf(progress),
  });

export type PageScreen = Screen["_tag"] | "Loading" | "Failed";

export const pageScreenOf = (model: OnboardingPageModel): PageScreen =>
  Workflow.match(model.workflow, {
    Loading: (): PageScreen => "Loading",
    Loaded: ({ progress }): PageScreen => shownScreen(model.action, progress)._tag,
    Failed: (): PageScreen => "Failed",
  });
