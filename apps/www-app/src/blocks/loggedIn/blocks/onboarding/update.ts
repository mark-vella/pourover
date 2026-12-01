import * as Array from "effect/Array";
import * as Equal from "effect/Equal";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { NotValidated, Valid } from "foldkit/fieldValidation";
import { modifyFields } from "foldkit/struct";

import type { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { Profile } from "@pourover/onboarding/Profile";
import { type Progress, dropsShownProfile, isErased } from "@pourover/onboarding/Progress";

import { OnboardingBlock } from "./block.ts";
import { FocusScreenHeading, SendStep, StartOnboarding } from "./command.ts";
import { OnboardingComposition } from "./composition.ts";
import { Action, Intent, type Model, Problem, ReminderStop, Workflow, canTake, stepOf } from "./model.ts";
import { OutMessage } from "./outMessage.ts";
import { profileOf, validateCountryCode, validateDisplayName } from "./profileForm.ts";
import { pageScreenOf } from "./screen.ts";
import { requestStop } from "./steps.ts";

const { makeFieldsStep, makeNoopStep, makeOutMessageStep } = OnboardingBlock;

type Field = Model["displayName"];

type ProblemResult = Readonly<{
  model: Model;
  outMessage?: typeof OutMessage.Type;
}>;

const sameProfile = Schema.toEquivalence(Profile);

const isRecorded = (intent: Intent, progress: Progress): boolean =>
  Intent.match(intent, {
    SaveProfile: ({ profile }) => progress.profile !== undefined && sameProfile(progress.profile, profile),
    AcceptTerms: () => progress.termsAcceptedAt !== undefined,
    Submit: () => progress.submittedAt !== undefined,
  });

const isSuperseded = (intent: Intent, progress: Progress): boolean =>
  isErased(progress) ||
  Intent.match(intent, {
    SaveProfile: () => progress.termsAcceptedAt !== undefined,
    AcceptTerms: () => progress.submittedAt !== undefined,
    Submit: () => progress.state === "completed",
  });

const isOffered = (intent: Intent, progress: Progress): boolean => Array.contains(progress.next, stepOf(intent));

const watchMoved = (action: Action, progress: Progress): Action =>
  Action.match(action, {
    Idle: () => action,
    Predicting: ({ intent }) => {
      if (isRecorded(intent, progress)) {
        return Action.Sending({ intent, recorded: true });
      }

      return isSuperseded(intent, progress) ? Action.Sending({ intent, recorded: false }) : action;
    },
    Sending: ({ intent }) => (isRecorded(intent, progress) ? Action.Sending({ intent, recorded: true }) : action),
    Confirming: ({ intent }) =>
      isRecorded(intent, progress) || isSuperseded(intent, progress) ? Action.Idle() : action,
    Refused: () => Action.Idle(),
    Unconfirmed: ({ intent }) =>
      isRecorded(intent, progress) || !isOffered(intent, progress) ? Action.Idle() : action,
  });

const replied = (action: Action): Action =>
  Action.match(action, {
    Idle: () => action,
    Predicting: ({ intent }) => Action.Confirming({ intent }),
    Sending: () => Action.Idle(),
    Confirming: () => action,
    Refused: () => action,
    Unconfirmed: () => action,
  });

const lostReply = (model: Model, intent: Intent, commandId: ClientCommandId): Action => {
  if (Action.guards.Sending(model.action) && model.action.recorded) {
    return Action.Idle();
  }

  const unconfirmed = Action.Unconfirmed({ intent, commandId });

  return Workflow.guards.Loaded(model.workflow) ? watchMoved(unconfirmed, model.workflow.progress) : unconfirmed;
};

const profileField = (
  startingOver: boolean,
  field: Field,
  progress: Progress,
  value: (profile: Profile) => string,
): Field => {
  if (startingOver) {
    return NotValidated({ value: "" });
  }

  return progress.profile === undefined ? field : Valid({ value: value(progress.profile) });
};

export const applyProgress = (model: Model, progress: Progress): Model => {
  const startingOver = dropsShownProfile(model.profileShown, progress);

  return modifyFields(model, {
    workflow: () => Workflow.Loaded({ progress }),
    action: (action) =>
      startingOver && Action.guards.Unconfirmed(action) ? Action.Idle() : watchMoved(action, progress),
    displayName: (field) => profileField(startingOver, field, progress, ({ displayName }) => displayName),
    countryCode: (field) => profileField(startingOver, field, progress, ({ countryCode }) => countryCode),
    profileShown: () => progress.profile !== undefined,
  });
};

const stopPage = (model: Model, problem: Problem): ProblemResult =>
  Problem.guards.SignedOut(problem)
    ? { model, outMessage: OutMessage.LostSession() }
    : { model: modifyFields(model, { workflow: () => Workflow.Failed({ problem }) }) };

const refuse = (model: Model, problem: Problem): ProblemResult =>
  Problem.guards.SignedOut(problem)
    ? { model, outMessage: OutMessage.LostSession() }
    : { model: modifyFields(model, { action: () => Action.Refused({ problem }) }) };

const stoppedReminders = (progress: Progress): ReminderStop =>
  Match.value(progress.state).pipe(
    Match.whenOr("not-started", "in-progress", "churned", () => ReminderStop.Stopped()),
    Match.whenOr("finishing", "completed", () => ReminderStop.NotNeeded()),
    Match.exhaustive,
  );

const screenFocus = (before: Model, after: Model) => {
  const shown = pageScreenOf(after);

  return shown === "Loading" || shown === pageScreenOf(before) ? [] : [FocusScreenHeading()];
};

const focusing = (before: Model, result: ProblemResult) => ({
  ...result,
  commands: screenFocus(before, result.model),
});

const resendOf = (action: Action, intent: Intent) =>
  Action.guards.Unconfirmed(action) && Equal.equals(action.intent, intent)
    ? Option.some(action.commandId)
    : Option.none();

const takeStep = (model: Model, intent: Intent) => {
  if (!canTake(model, stepOf(intent))) {
    return { model };
  }

  const predicting = modifyFields(model, { action: () => Action.Predicting({ intent }) });

  return {
    model: predicting,
    commands: [
      SendStep({ userId: model.userId, intent, resend: resendOf(model.action, intent) }),
      ...screenFocus(model, predicting),
    ],
  };
};

export const update = OnboardingComposition.makeUpdate({
  ReceivedProgress: (model, { progress }) => focusing(model, { model: applyProgress(model, progress) }),

  FailedWatchProgress: (model, { problem }) => focusing(model, stopPage(model, problem)),

  ReceivedDeletion: makeOutMessageStep(() => OutMessage.DeletedAccount()),

  SucceededStartOnboarding: makeNoopStep(),

  FailedStartOnboarding: (model, { problem }) =>
    Workflow.guards.Loaded(model.workflow) && !Problem.guards.SignedOut(problem)
      ? { model }
      : focusing(model, stopPage(model, problem)),

  ClickedRetry: (model) => ({
    model: modifyFields(model, { workflow: () => Workflow.Loading() }),
    commands: [StartOnboarding({ userId: model.userId })],
  }),

  ChangedDisplayName: makeFieldsStep.fromMessage(({ value }) => ({
    displayName: () => validateDisplayName(value),
  })),

  ChangedCountryCode: makeFieldsStep.fromMessage(({ value }) => ({
    countryCode: () => validateCountryCode(value),
  })),

  SubmittedProfileForm: (model) => {
    if (!canTake(model, "profile")) {
      return { model };
    }

    return Option.match(profileOf(model), {
      onNone: () => ({
        model: modifyFields(model, {
          displayName: (field) => validateDisplayName(field.value),
          countryCode: (field) => validateCountryCode(field.value),
        }),
      }),
      onSome: (profile) => takeStep(model, Intent.SaveProfile({ profile })),
    });
  },

  ClickedAcceptTerms: (model) => takeStep(model, Intent.AcceptTerms()),

  ClickedSubmit: (model) => takeStep(model, Intent.Submit()),

  SucceededStep: makeFieldsStep(() => ({ action: replied })),

  FailedStep: (model, { intent, problem, commandId }) =>
    focusing(
      model,
      Problem.guards.Unavailable(problem)
        ? { model: modifyFields(model, { action: () => lostReply(model, intent, commandId) }) }
        : refuse(model, problem),
    ),

  SucceededStopReminders: makeFieldsStep.fromMessage(({ progress }) => ({
    reminderStop: () => stoppedReminders(progress),
  })),

  FailedStopReminders: (model, { problem }) =>
    Problem.guards.SignedOut(problem)
      ? { model, outMessage: OutMessage.LostSession() }
      : { model: modifyFields(model, { reminderStop: () => ReminderStop.Failed({ problem }) }) },

  ClickedRetryStopReminders: requestStop,

  InformedOfStopRemindersLink: requestStop,

  InformedOfWatchRestart: makeFieldsStep(() => ({
    workflow: (workflow) => (Workflow.guards.Loaded(workflow) ? Workflow.Loading() : workflow),
  })),

  CompletedFocusScreenHeading: makeNoopStep(),
});
