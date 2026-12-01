import * as Array from "effect/Array";
import * as Schema from "effect/Schema";
import { Field } from "foldkit/fieldValidation";
import { defineTaggedUnion } from "foldkit/schema";

import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { Profile } from "@pourover/onboarding/Profile";
import { Progress, Step } from "@pourover/onboarding/Progress";
import { UserId } from "@pourover/onboarding/UserId";

export const Problem = defineTaggedUnion({
  StepNotAllowed: { step: Step },
  Forbidden: {},
  SignedOut: {},
  Unavailable: {},
});

export type Problem = typeof Problem.Type;

export const Workflow = defineTaggedUnion({
  Loading: {},
  Loaded: { progress: Progress },
  Failed: { problem: Problem },
});

export const Intent = defineTaggedUnion({
  SaveProfile: { profile: Profile },
  AcceptTerms: {},
  Submit: {},
});

export type Intent = typeof Intent.Type;

export const Action = defineTaggedUnion({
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
  Intent.match<Step>(intent, {
    SaveProfile: () => "profile",
    AcceptTerms: () => "terms",
    Submit: () => "submit",
  });

export const ReminderStop = defineTaggedUnion({
  NotAsked: {},
  Stopping: {},
  Stopped: {},
  NotNeeded: {},
  Failed: { problem: Problem },
});

export type ReminderStop = typeof ReminderStop.Type;

export const Model = Schema.Struct({
  userId: UserId,
  workflow: Workflow,
  displayName: Field(Schema.String),
  countryCode: Field(Schema.String),
  profileShown: Schema.Boolean,
  action: Action,
  reminderStop: ReminderStop,
});

export type Model = typeof Model.Type;

export const canTake = (model: Model, step: Step): boolean =>
  !isSending(model.action) &&
  Workflow.guards.Loaded(model.workflow) &&
  Array.contains(model.workflow.progress.next, step);
