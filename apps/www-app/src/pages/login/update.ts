import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import type * as Component from "effect/ui/Component";
import * as UiStruct from "effect/ui/UiStruct";

import * as FieldModule from "@pourover/ui-www/Field";

import { redactPassword } from "../../domain/Password.ts";
import { carriesStopReminders, resetTokenOf } from "../../routes.ts";
import * as LoginCommand from "./command.ts";
import * as Form from "./form.ts";
import { LoginPageEvents, LoginPageMessage } from "./message.ts";
import * as Model from "./model.ts";

type Update = Component.Update<Model.LoginPageModel, LoginPageMessage, LoginPageEvents, {}>;

const isSubmitting = (model: Model.LoginPageModel) => Model.Submission.guards.Submitting(model.submission);

const emptyPassword = () => FieldModule.NotValidated({ value: redactPassword("") });

const settle = ($: Update, next: { readonly model: Model.LoginPageModel; readonly submission: Model.Submission }) =>
  $.set(UiStruct.evolve(next.model, { submission: next.submission })).run(
    LoginCommand.focusFirstField(next.model.mode),
  );

const switchMode = (model: Model.LoginPageModel, mode: Model.Mode): Model.LoginPageModel =>
  UiStruct.evolve(model, {
    mode,
    password: Predicate.isTagged(model.password, "NotValidated")
      ? emptyPassword()
      : Function.pipe(model.password.value, Form.validatePassword(mode)),
    submission: Model.Submission.Idle(),
  });

const submit = ($: Update) => {
  const { model } = $;

  if (isSubmitting(model) || !Form.isFormValid(model)) {
    return model;
  }

  const command = Model.Mode.match(model.mode, {
    SignIn: () =>
      LoginCommand.SignIn.make({
        email: model.email.value,
        password: model.password.value,
        stopReminders: model.stopReminders,
      }),
    RequestReset: () => LoginCommand.RequestPasswordReset.make({ email: model.email.value }),
    ChooseNewPassword: (choose) =>
      LoginCommand.ResetPassword.make({ token: choose.token, newPassword: model.password.value }),
    SignUp: () =>
      LoginCommand.SignUp.make({
        name: model.name.value,
        email: model.email.value,
        password: model.password.value,
        stopReminders: model.stopReminders,
      }),
  });

  return $.set(UiStruct.evolve(model, { submission: Model.Submission.Submitting() })).run(command);
};

/** Applies a login page message to produce the next model and any authentication commands or login events. */
export const update = ($: Update, message: LoginPageMessage) =>
  LoginPageMessage.match(message, {
    ChangedName: (changed) =>
      isSubmitting($.model)
        ? $.model
        : UiStruct.evolve($.model, { name: Form.validateName(changed.value), submission: Model.Submission.Idle() }),

    ChangedEmail: (changed) =>
      isSubmitting($.model)
        ? $.model
        : UiStruct.evolve($.model, { email: Form.validateEmail(changed.value), submission: Model.Submission.Idle() }),

    ChangedPassword: (changed) =>
      isSubmitting($.model)
        ? $.model
        : UiStruct.evolve($.model, {
            password: Function.pipe(changed.value, Form.validatePassword($.model.mode)),
            submission: Model.Submission.Idle(),
          }),

    ClickedSignInMode: () => (isSubmitting($.model) ? $.model : switchMode($.model, Model.Mode.SignIn())),

    ClickedSignUpMode: () => (isSubmitting($.model) ? $.model : switchMode($.model, Model.Mode.SignUp())),

    SubmittedForm: () => submit($),

    ClickedSendMagicLink: () =>
      isSubmitting($.model) || !Form.isEmailValid($.model)
        ? $.model
        : $.set(UiStruct.evolve($.model, { submission: Model.Submission.Submitting() })).run(
            LoginCommand.SendMagicLink.make({ email: $.model.email.value, stopReminders: $.model.stopReminders }),
          ),

    SucceededSignIn: (succeeded) =>
      $.emit(LoginPageEvents.SucceededLogin({ actor: succeeded.actor, stopReminders: $.model.stopReminders })),

    FailedSignIn: (failed) =>
      settle($, { model: $.model, submission: Model.Submission.Failed({ problem: failed.problem }) }),

    SucceededSignUp: (succeeded) =>
      settle($, { model: $.model, submission: Model.Submission.SentVerification({ email: succeeded.email }) }),

    FailedSignUp: (failed) =>
      settle($, { model: $.model, submission: Model.Submission.Failed({ problem: failed.problem }) }),

    SucceededSendMagicLink: (succeeded) =>
      settle($, { model: $.model, submission: Model.Submission.SentMagicLink({ email: succeeded.email }) }),

    FailedSendMagicLink: (failed) =>
      settle($, { model: $.model, submission: Model.Submission.Failed({ problem: failed.problem }) }),

    ChangedRoute: (changed) => {
      const stopped = carriesStopReminders(changed.route) ? UiStruct.evolve($.model, { stopReminders: true }) : $.model;

      return Option.match(resetTokenOf(changed.route), {
        onNone: () => stopped,
        onSome: (token) => UiStruct.evolve(stopped, { ...Model.landedOn(token), password: emptyPassword() }),
      });
    },

    ClickedForgotPassword: () => (isSubmitting($.model) ? $.model : switchMode($.model, Model.Mode.RequestReset())),

    SucceededRequestPasswordReset: (succeeded) =>
      settle($, { model: $.model, submission: Model.Submission.SentPasswordReset({ email: succeeded.email }) }),

    FailedRequestPasswordReset: (failed) =>
      settle($, { model: $.model, submission: Model.Submission.Failed({ problem: failed.problem }) }),

    SucceededResetPassword: () =>
      $.set(
        UiStruct.evolve($.model, {
          mode: Model.Mode.SignIn(),
          password: emptyPassword(),
          submission: Model.Submission.PasswordReset(),
        }),
      ).run(LoginCommand.leaveResetPage(), LoginCommand.focusFirstField(Model.Mode.SignIn())),

    // A spent link cannot be retried, so the page asks for a new one.
    FailedResetPassword: (failed) =>
      Model.AuthProblem.guards.ResetLinkInvalid(failed.problem)
        ? settle($, {
            model: UiStruct.evolve($.model, { mode: Model.Mode.RequestReset(), password: emptyPassword() }),
            submission: Model.Submission.Failed({ problem: failed.problem }),
          })
        : settle($, { model: $.model, submission: Model.Submission.Failed({ problem: failed.problem }) }),
  });
