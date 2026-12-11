import * as Match from "effect/Match";
import * as UiSchema from "effect/ui/UiSchema";

import { type Progress, isErased } from "@pourover/onboarding/Progress";

import * as Model from "./model.ts";

type Screen = typeof Screen.Type;

/** Schema for the concrete onboarding screens shown once workflow progress has loaded. */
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

const expectedScreen = (intent: Model.Intent): Screen =>
  Model.Intent.match(intent, {
    SaveProfile: () => Screen.Terms(),
    AcceptTerms: () => Screen.Submit(),
    Submit: () => Screen.Finishing(),
  });

/** Resolves the onboarding screen to display from the optimistic `action` and watched `progress`. */
export const shownScreen = (action: Model.Action, progress: Progress): Screen =>
  Model.Action.match(action, {
    Idle: () => screenOf(progress),
    Predicting: (predicting) => expectedScreen(predicting.intent),
    Sending: () => screenOf(progress),
    Confirming: (confirming) => expectedScreen(confirming.intent),
    Refused: () => screenOf(progress),
    Unconfirmed: () => screenOf(progress),
  });

/** Tag identifying the current onboarding page screen, including loading and error states. */
export type PageScreen = Screen["_tag"] | "Loading" | "Failed";

/** Returns the active `PageScreen` tag for focus management and screen-transition detection. */
export const pageScreenOf = (model: Model.OnboardingPageModel): PageScreen =>
  Match.value(model.workflow).pipe(
    Match.withReturnType<PageScreen>(),
    Match.tagsExhaustive({
      Loading: () => "Loading",
      Loaded: (loaded) => shownScreen(model.action, loaded.progress)._tag,
      Failed: () => "Failed",
    }),
  );
