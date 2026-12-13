import * as Array from "effect/Array";
import * as Equal from "effect/Equal";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type * as Component from "@effect/ui/Component";
import * as UiStruct from "@effect/ui/UiStruct";

import type { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { Profile } from "@pourover/onboarding/Profile";
import { type Progress, dropsShownProfile, isErased } from "@pourover/onboarding/Progress";
import { NotValidated, Valid } from "@pourover/ui-www/Field";

import { ApplicationRoute, carriesStopReminders } from "../../routes.ts";
import { SendStep, StopReminders, focusScreenHeading, startOnboarding } from "./command.ts";
import { OnboardingPageEvents, OnboardingPageMessage } from "./message.ts";
import { Action, Intent, type OnboardingPageModel, Problem, ReminderStop, Workflow, canTake, stepOf } from "./model.ts";
import { profileOf, validateCountryCode, validateDisplayName } from "./profileForm.ts";
import { pageScreenOf } from "./screen.ts";

type Update = Component.Update<OnboardingPageModel, OnboardingPageMessage, OnboardingPageEvents, {}>;

type Field = OnboardingPageModel["displayName"];

type ProblemResult = Readonly<{
  model: OnboardingPageModel;
  event?: OnboardingPageEvents;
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

const lostReply = (model: OnboardingPageModel, intent: Intent, commandId: ClientCommandId): Action => {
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

export const applyProgress = (model: OnboardingPageModel, progress: Progress): OnboardingPageModel => {
  const startingOver = dropsShownProfile(model.profileShown, progress);

  return UiStruct.evolve(model, {
    workflow: Workflow.Loaded({ progress }),
    action: (action) =>
      startingOver && Action.guards.Unconfirmed(action) ? Action.Idle() : watchMoved(action, progress),
    displayName: (field) => profileField(startingOver, field, progress, ({ displayName }) => displayName),
    countryCode: (field) => profileField(startingOver, field, progress, ({ countryCode }) => countryCode),
    profileShown: progress.profile !== undefined,
  });
};

const stopPage = (model: OnboardingPageModel, problem: Problem): ProblemResult =>
  Problem.guards.SignedOut(problem)
    ? { model, event: OnboardingPageEvents.LostSession() }
    : { model: UiStruct.evolve(model, { workflow: Workflow.Failed({ problem }) }) };

const refuse = (model: OnboardingPageModel, problem: Problem): ProblemResult =>
  Problem.guards.SignedOut(problem)
    ? { model, event: OnboardingPageEvents.LostSession() }
    : { model: UiStruct.evolve(model, { action: Action.Refused({ problem }) }) };

const stoppedReminders = (progress: Progress): ReminderStop =>
  Match.value(progress.state).pipe(
    Match.whenOr("not-started", "in-progress", "churned", () => ReminderStop.Stopped()),
    Match.whenOr("finishing", "completed", () => ReminderStop.NotNeeded()),
    Match.exhaustive,
  );

const screenFocus = (before: OnboardingPageModel, after: OnboardingPageModel) => {
  const shown = pageScreenOf(after);

  return shown === "Loading" || shown === pageScreenOf(before) ? [] : [focusScreenHeading()];
};

const focusing = ($: Update, before: OnboardingPageModel, { model, event }: ProblemResult) => {
  const step = $.set(model).run(...screenFocus(before, model));

  return event === undefined ? step : step.emit(event);
};

const resendOf = (action: Action, intent: Intent) =>
  Action.guards.Unconfirmed(action) && Equal.equals(action.intent, intent)
    ? Option.some(action.commandId)
    : Option.none();

const takeStep = ($: Update, model: OnboardingPageModel, intent: Intent) => {
  if (!canTake(model, stepOf(intent))) {
    return model;
  }

  const predicting = UiStruct.evolve(model, { action: Action.Predicting({ intent }) });

  return $.set(predicting).run(
    SendStep.make({ userId: model.userId, intent, resend: resendOf(model.action, intent) }),
    ...screenFocus(model, predicting),
  );
};

/** Asks to stop reminder emails, unless a stop is already on its way. */
export const requestStop = (model: OnboardingPageModel) => ({
  model: UiStruct.evolve(model, { reminderStop: ReminderStop.Stopping() }),
  commands: Array.filter(
    [StopReminders.make({ userId: model.userId })],
    () => !ReminderStop.guards.Stopping(model.reminderStop),
  ),
});

const stopping = ($: Update, model: OnboardingPageModel) => {
  const { model: next, commands } = requestStop(model);

  return $.set(next).run(...commands);
};

const isOnboarding = ApplicationRoute.guards.Onboarding;

export const update = ($: Update, message: OnboardingPageMessage) =>
  OnboardingPageMessage.match(message, {
    ReceivedProgress: ({ progress }) => focusing($, $.model, { model: applyProgress($.model, progress) }),

    FailedWatchProgress: ({ problem }) => focusing($, $.model, stopPage($.model, problem)),

    ReceivedDeletion: () => $.emit(OnboardingPageEvents.DeletedAccount()),

    FailedStartOnboarding: ({ problem }) =>
      Workflow.guards.Loaded($.model.workflow) && !Problem.guards.SignedOut(problem)
        ? $.model
        : focusing($, $.model, stopPage($.model, problem)),

    ClickedRetry: () =>
      $.set(UiStruct.evolve($.model, { workflow: Workflow.Loading() })).run(startOnboarding($.model.userId)),

    ChangedDisplayName: ({ value }) => UiStruct.evolve($.model, { displayName: validateDisplayName(value) }),

    ChangedCountryCode: ({ value }) => UiStruct.evolve($.model, { countryCode: validateCountryCode(value) }),

    SubmittedProfileForm: () => {
      const { model } = $;

      if (!canTake(model, "profile")) {
        return model;
      }

      return Option.match(profileOf(model), {
        onNone: () =>
          UiStruct.evolve(model, {
            displayName: (field) => validateDisplayName(field.value),
            countryCode: (field) => validateCountryCode(field.value),
          }),
        onSome: (profile) => takeStep($, model, Intent.SaveProfile({ profile })),
      });
    },

    ClickedAcceptTerms: () => takeStep($, $.model, Intent.AcceptTerms()),

    ClickedSubmit: () => takeStep($, $.model, Intent.Submit()),

    SucceededStep: () => UiStruct.evolve($.model, { action: replied }),

    FailedStep: ({ intent, problem, commandId }) =>
      focusing(
        $,
        $.model,
        Problem.guards.Unavailable(problem)
          ? { model: UiStruct.evolve($.model, { action: lostReply($.model, intent, commandId) }) }
          : refuse($.model, problem),
      ),

    SucceededStopReminders: ({ progress }) => UiStruct.evolve($.model, { reminderStop: stoppedReminders(progress) }),

    FailedStopReminders: ({ problem }) =>
      Problem.guards.SignedOut(problem)
        ? $.emit(OnboardingPageEvents.LostSession())
        : UiStruct.evolve($.model, { reminderStop: ReminderStop.Failed({ problem }) }),

    ClickedRetryStopReminders: () => stopping($, $.model),

    // Entering the page drops shown progress to loading in this update, so no stale screen paints before the
    // restarted watch's first frame; a stopped page stays stopped.
    ChangedRoute: ({ route }) => {
      const entering = !isOnboarding($.model.route) && isOnboarding(route);

      const moved = UiStruct.evolve($.model, {
        route,
        workflow: (workflow) => (entering && Workflow.guards.Loaded(workflow) ? Workflow.Loading() : workflow),
      });

      return carriesStopReminders(route) ? stopping($, moved) : moved;
    },
  });
