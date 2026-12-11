import * as Array from "effect/Array";
import * as Equal from "effect/Equal";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Component from "effect/ui/Component";
import * as UiStruct from "effect/ui/UiStruct";

import type { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { Profile } from "@pourover/onboarding/Profile";
import { type Progress, dropsShownProfile, isErased } from "@pourover/onboarding/Progress";
import * as FieldModule from "@pourover/ui-www/Field";

import { ApplicationRoute, carriesStopReminders } from "../../routes.ts";
import * as OnboardingCommand from "./command.ts";
import { OnboardingPageEvents, OnboardingPageMessage } from "./message.ts";
import * as Model from "./model.ts";
import * as ProfileForm from "./profileForm.ts";
import { pageScreenOf } from "./screen.ts";

type Update = Component.Update<Model.OnboardingPageModel, OnboardingPageMessage, OnboardingPageEvents, {}>;

type ProblemResult = Readonly<{
  model: Model.OnboardingPageModel;
  maybeEvent: Option.Option<OnboardingPageEvents>;
}>;

const sameProfile = Schema.toEquivalence(Profile);

const isRecorded = (intent: Model.Intent, progress: Progress): boolean =>
  Model.Intent.match(intent, {
    SaveProfile: (save) => progress.profile !== undefined && sameProfile(progress.profile, save.profile),
    AcceptTerms: () => progress.termsAcceptedAt !== undefined,
    Submit: () => progress.submittedAt !== undefined,
  });

const isSuperseded = (intent: Model.Intent, progress: Progress): boolean =>
  isErased(progress) ||
  Model.Intent.match(intent, {
    SaveProfile: () => progress.termsAcceptedAt !== undefined,
    AcceptTerms: () => progress.submittedAt !== undefined,
    Submit: () => progress.state === "completed",
  });

const isOffered = (intent: Model.Intent, progress: Progress): boolean =>
  Array.contains(progress.next, Model.stepOf(intent));

const watchMoved = (action: Model.Action, progress: Progress): Model.Action =>
  Model.Action.match(action, {
    Idle: () => action,
    Predicting: (predicting) => {
      if (isRecorded(predicting.intent, progress)) {
        return Model.Action.Sending({ intent: predicting.intent, recorded: true });
      }

      return isSuperseded(predicting.intent, progress)
        ? Model.Action.Sending({ intent: predicting.intent, recorded: false })
        : action;
    },
    Sending: (sending) =>
      isRecorded(sending.intent, progress) ? Model.Action.Sending({ intent: sending.intent, recorded: true }) : action,
    Confirming: (confirming) =>
      isRecorded(confirming.intent, progress) || isSuperseded(confirming.intent, progress)
        ? Model.Action.Idle()
        : action,
    Refused: () => Model.Action.Idle(),
    Unconfirmed: (unconfirmed) =>
      isRecorded(unconfirmed.intent, progress) || !isOffered(unconfirmed.intent, progress)
        ? Model.Action.Idle()
        : action,
  });

const replied = (action: Model.Action): Model.Action =>
  Model.Action.match(action, {
    Idle: () => action,
    Predicting: (predicting) => Model.Action.Confirming({ intent: predicting.intent }),
    Sending: () => Model.Action.Idle(),
    Confirming: () => action,
    Refused: () => action,
    Unconfirmed: () => action,
  });

const lostReply = (
  model: Model.OnboardingPageModel,
  failed: { readonly intent: Model.Intent; readonly commandId: ClientCommandId },
): Model.Action => {
  if (Model.Action.guards.Sending(model.action) && model.action.recorded) {
    return Model.Action.Idle();
  }

  const unconfirmed = Model.Action.Unconfirmed({ intent: failed.intent, commandId: failed.commandId });

  return Model.Workflow.guards.Loaded(model.workflow) ? watchMoved(unconfirmed, model.workflow.progress) : unconfirmed;
};

/** Applies a live `Progress` snapshot to the onboarding model, updating optimistic action state and profile fields. */
export const applyProgress = (model: Model.OnboardingPageModel, progress: Progress): Model.OnboardingPageModel => {
  const startingOver = dropsShownProfile(model.profileShown, progress);

  const profileField = (
    field: FieldModule.Field<string>,
    value: (profile: Profile) => string,
  ): FieldModule.Field<string> => {
    if (startingOver) {
      return FieldModule.NotValidated({ value: "" });
    }

    return progress.profile === undefined ? field : FieldModule.Valid({ value: value(progress.profile) });
  };

  return UiStruct.evolve(model, {
    workflow: Model.Workflow.Loaded({ progress }),
    action: (action) =>
      startingOver && Model.Action.guards.Unconfirmed(action) ? Model.Action.Idle() : watchMoved(action, progress),
    displayName: (field) => profileField(field, (profile) => profile.displayName),
    countryCode: (field) => profileField(field, (profile) => profile.countryCode),
    profileShown: progress.profile !== undefined,
  });
};

const stopPage = (model: Model.OnboardingPageModel, problem: Model.Problem): ProblemResult =>
  Model.Problem.guards.SignedOut(problem)
    ? { model, maybeEvent: Option.some(OnboardingPageEvents.LostSession()) }
    : { model: UiStruct.evolve(model, { workflow: Model.Workflow.Failed({ problem }) }), maybeEvent: Option.none() };

const refuse = (model: Model.OnboardingPageModel, problem: Model.Problem): ProblemResult =>
  Model.Problem.guards.SignedOut(problem)
    ? { model, maybeEvent: Option.some(OnboardingPageEvents.LostSession()) }
    : { model: UiStruct.evolve(model, { action: Model.Action.Refused({ problem }) }), maybeEvent: Option.none() };

const stoppedReminders = (progress: Progress): Model.ReminderStop =>
  Match.value(progress.state).pipe(
    Match.whenOr("not-started", "in-progress", "churned", () => Model.ReminderStop.Stopped()),
    Match.whenOr("finishing", "completed", () => Model.ReminderStop.NotNeeded()),
    Match.exhaustive,
  );

const screenFocus = (before: Model.OnboardingPageModel, after: Model.OnboardingPageModel) => {
  const shown = pageScreenOf(after);

  return shown === "Loading" || shown === pageScreenOf(before) ? [] : [OnboardingCommand.focusScreenHeading()];
};

const focusing = ($: Update, result: ProblemResult) => {
  const step = $.set(result.model).run(...screenFocus($.model, result.model));

  return Option.match(result.maybeEvent, {
    onNone: () => step,
    onSome: (event) => step.emit(event),
  });
};

const resendOf = (action: Model.Action, intent: Model.Intent) =>
  Model.Action.guards.Unconfirmed(action) && Equal.equals(action.intent, intent)
    ? Option.some(action.commandId)
    : Option.none();

const takeStep = ($: Update, intent: Model.Intent) => {
  const { model } = $;

  if (!Model.canTake(model, Model.stepOf(intent))) {
    return model;
  }

  const predicting = UiStruct.evolve(model, { action: Model.Action.Predicting({ intent }) });

  return $.set(predicting).run(
    OnboardingCommand.SendStep.make({ userId: model.userId, intent, resend: resendOf(model.action, intent) }),
    ...screenFocus(model, predicting),
  );
};

/** Marks reminders as stopping and emits `StopReminders` unless a stop request is already in flight. */
export const requestStop = (model: Model.OnboardingPageModel) => ({
  model: UiStruct.evolve(model, { reminderStop: Model.ReminderStop.Stopping() }),
  commands: Array.filter(
    [OnboardingCommand.StopReminders.make({ userId: model.userId })],
    () => !Model.ReminderStop.guards.Stopping(model.reminderStop),
  ),
});

const stopping = ($: Update, model: Model.OnboardingPageModel) => {
  const { model: next, commands } = requestStop(model);

  return $.set(next).run(...commands);
};

const isOnboarding = ApplicationRoute.guards.Onboarding;

/** Applies an onboarding page message to produce the next model and any commands or parent events. */
export const update = ($: Update, message: OnboardingPageMessage) =>
  OnboardingPageMessage.match(message, {
    ReceivedProgress: (received) =>
      focusing($, { model: applyProgress($.model, received.progress), maybeEvent: Option.none() }),

    FailedWatchProgress: (failed) => focusing($, stopPage($.model, failed.problem)),

    ReceivedDeletion: () => $.emit(OnboardingPageEvents.DeletedAccount()),

    FailedStartOnboarding: (failed) =>
      Model.Workflow.guards.Loaded($.model.workflow) && !Model.Problem.guards.SignedOut(failed.problem)
        ? $.model
        : focusing($, stopPage($.model, failed.problem)),

    ClickedRetry: () =>
      $.set(UiStruct.evolve($.model, { workflow: Model.Workflow.Loading() })).run(
        OnboardingCommand.startOnboarding($.model.userId),
      ),

    ChangedDisplayName: (changed) =>
      UiStruct.evolve($.model, { displayName: ProfileForm.validateDisplayName(changed.value) }),

    ChangedCountryCode: (changed) =>
      UiStruct.evolve($.model, { countryCode: ProfileForm.validateCountryCode(changed.value) }),

    SubmittedProfileForm: () => {
      const { model } = $;

      if (!Model.canTake(model, "profile")) {
        return model;
      }

      return Option.match(ProfileForm.profileOf(model), {
        onNone: () =>
          UiStruct.evolve(model, {
            displayName: (field) => ProfileForm.validateDisplayName(field.value),
            countryCode: (field) => ProfileForm.validateCountryCode(field.value),
          }),
        onSome: (profile) => takeStep($, Model.Intent.SaveProfile({ profile })),
      });
    },

    ClickedAcceptTerms: () => takeStep($, Model.Intent.AcceptTerms()),

    ClickedSubmit: () => takeStep($, Model.Intent.Submit()),

    SucceededStep: () => UiStruct.evolve($.model, { action: replied }),

    FailedStep: (failed) =>
      focusing(
        $,
        Model.Problem.guards.Unavailable(failed.problem)
          ? {
              model: UiStruct.evolve($.model, {
                action: lostReply($.model, { intent: failed.intent, commandId: failed.commandId }),
              }),
              maybeEvent: Option.none(),
            }
          : refuse($.model, failed.problem),
      ),

    SucceededStopReminders: (succeeded) =>
      UiStruct.evolve($.model, { reminderStop: stoppedReminders(succeeded.progress) }),

    FailedStopReminders: (failed) =>
      Model.Problem.guards.SignedOut(failed.problem)
        ? $.emit(OnboardingPageEvents.LostSession())
        : UiStruct.evolve($.model, { reminderStop: Model.ReminderStop.Failed({ problem: failed.problem }) }),

    ClickedRetryStopReminders: () => stopping($, $.model),

    // Entering the page drops shown progress to loading in this update, so no stale screen paints before the
    // restarted watch's first frame; a stopped page stays stopped.
    ChangedRoute: (changed) => {
      const entering = !isOnboarding($.model.route) && isOnboarding(changed.route);

      const moved = UiStruct.evolve($.model, {
        route: changed.route,
        workflow: (workflow) =>
          entering && Model.Workflow.guards.Loaded(workflow) ? Model.Workflow.Loading() : workflow,
      });

      return carriesStopReminders(changed.route) ? stopping($, moved) : moved;
    },
  });
