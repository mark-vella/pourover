import * as Array from "effect/Array";
import * as Match from "effect/Match";
import * as Schema from "effect/Schema";
import * as UiSchema from "effect/ui/UiSchema";

import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { Profile } from "@pourover/onboarding/Profile";
import { Progress, Step } from "@pourover/onboarding/Progress";
import { UserId } from "@pourover/onboarding/UserId";
import { Field, NotValidated } from "@pourover/ui-www/Field";

import { LoggedInRoute } from "../../routes.ts";

/** Failure classification for onboarding commands and progress watches. */
export type Problem = typeof Problem.Type;

/** Schema for onboarding command and watch failure classifications. */
export const Problem = UiSchema.TaggedEnum({
  StepNotAllowed: { step: Step },
  Forbidden: {},
  SignedOut: {},
  Unavailable: {},
});

/** Loading and live-watched state of the client's onboarding workflow. */
export type Workflow = typeof Workflow.Type;

/** Schema for the client's onboarding workflow state. */
export const Workflow = UiSchema.TaggedEnum({
  Loading: {},
  Loaded: { progress: Progress },
  Failed: { problem: Problem },
});

/** Client step action submitted during onboarding. */
export type Intent = typeof Intent.Type;

/** Schema for onboarding step intents. */
export const Intent = UiSchema.TaggedEnum({
  SaveProfile: { profile: Profile },
  AcceptTerms: {},
  Submit: {},
});

/** Optimistic step-submission lifecycle state on the onboarding page. */
export type Action = typeof Action.Type;

/** Schema for the onboarding page's optimistic step-submission state machine. */
export const Action = UiSchema.TaggedEnum({
  Idle: {},
  Predicting: { intent: Intent },
  Sending: { intent: Intent, recorded: Schema.Boolean },
  Confirming: { intent: Intent },
  Refused: { problem: Problem },
  Unconfirmed: { intent: Intent, commandId: ClientCommandId },
});

const isSending = (action: Action): boolean => Action.guards.Predicting(action) || Action.guards.Sending(action);

/** Maps an onboarding `Intent` to its corresponding workflow `Step`. */
export const stepOf: (intent: Intent) => Step = Match.type<Intent>().pipe(
  Match.withReturnType<Step>(),
  Match.tagsExhaustive({
    SaveProfile: () => "profile",
    AcceptTerms: () => "terms",
    Submit: () => "submit",
  }),
);

/** Status of the reminder-email opt-out request triggered from a reminder link. */
export type ReminderStop = typeof ReminderStop.Type;

/** Schema for the reminder-email opt-out request status. */
export const ReminderStop = UiSchema.TaggedEnum({
  NotAsked: {},
  Stopping: {},
  Stopped: {},
  NotNeeded: {},
  Failed: { problem: Problem },
});

/** Onboarding page model holding the watched workflow, route (controlling watch lifetime), draft form, and step action. */
export type OnboardingPageModel = typeof OnboardingPageModel.Type;

/** Schema for the onboarding page model. */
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

/** Creates the initial loading onboarding page model for `userId` at `route`. */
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

/** Reports whether the client may currently take `step` given the watched progress and in-flight action. */
export const canTake = (model: OnboardingPageModel, step: Step): boolean =>
  !isSending(model.action) &&
  Workflow.guards.Loaded(model.workflow) &&
  Array.contains(model.workflow.progress.next, step);
