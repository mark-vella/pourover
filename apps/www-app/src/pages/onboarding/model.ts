import * as Array from "effect/Array";
import * as Schema from "effect/Schema";

import * as UiSchema from "@effect/ui/UiSchema";

import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { Profile } from "@pourover/onboarding/Profile";
import { Progress, Step } from "@pourover/onboarding/Progress";
import { UserId } from "@pourover/onboarding/UserId";
import { Field, NotValidated } from "@pourover/ui-www/Field";

import { LoggedInRoute } from "../../routes.ts";

export const Problem = UiSchema.TaggedEnum({
  StepNotAllowed: { step: Step },
  Forbidden: {},
  SignedOut: {},
  Unavailable: {},
});

export type Problem = typeof Problem.Type;

export const Workflow = UiSchema.TaggedEnum({
  Loading: {},
  Loaded: { progress: Progress },
  Failed: { problem: Problem },
});

export type Workflow = typeof Workflow.Type;

export const Intent = UiSchema.TaggedEnum({
  SaveProfile: { profile: Profile },
  AcceptTerms: {},
  Submit: {},
});

export type Intent = typeof Intent.Type;

export const Action = UiSchema.TaggedEnum({
  Idle: {},
  Predicting: { intent: Intent },
  Sending: { intent: Intent, recorded: Schema.Boolean },
  Confirming: { intent: Intent },
  Refused: { problem: Problem },
  Unconfirmed: { intent: Intent, commandId: ClientCommandId },
});

export type Action = typeof Action.Type;

const isSending = (action: Action): boolean => Action.guards.Predicting(action) || Action.guards.Sending(action);

export const stepOf = (intent: Intent): Step =>
  Intent.match(intent, {
    SaveProfile: (): Step => "profile",
    AcceptTerms: (): Step => "terms",
    Submit: (): Step => "submit",
  });

export const ReminderStop = UiSchema.TaggedEnum({
  NotAsked: {},
  Stopping: {},
  Stopped: {},
  NotNeeded: {},
  Failed: { problem: Problem },
});

export type ReminderStop = typeof ReminderStop.Type;

/** The page's state, with the route it holds at the last address it heard, which decides whether the watch runs. */
export const OnboardingPageModel = Schema.Struct({
  userId: UserId,
  route: LoggedInRoute,
  workflow: Workflow,
  displayName: Field(Schema.String),
  countryCode: Field(Schema.String),
  profileShown: Schema.Boolean,
  action: Action,
  reminderStop: ReminderStop,
});

export type OnboardingPageModel = typeof OnboardingPageModel.Type;

export const initModel = (userId: UserId, route: LoggedInRoute): OnboardingPageModel => ({
  userId,
  route,
  workflow: Workflow.Loading(),
  displayName: NotValidated({ value: "" }),
  countryCode: NotValidated({ value: "" }),
  profileShown: false,
  action: Action.Idle(),
  reminderStop: ReminderStop.NotAsked(),
});

export const canTake = (model: OnboardingPageModel, step: Step): boolean =>
  !isSending(model.action) &&
  Workflow.guards.Loaded(model.workflow) &&
  Array.contains(model.workflow.progress.next, step);
