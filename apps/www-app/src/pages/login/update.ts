import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";

import type * as Component from "@effect/ui/Component";
import * as UiStruct from "@effect/ui/UiStruct";

import { NotValidated } from "@pourover/ui-www/Field";

import { redactPassword } from "../../domain/Password.ts";
import { carriesStopReminders, resetTokenOf } from "../../routes.ts";
import {
  RequestPasswordReset,
  ResetPassword,
  SendMagicLink,
  SignIn,
  SignUp,
  focusFirstField,
  leaveResetPage,
} from "./command.ts";
import { isEmailValid, isFormValid, validateEmail, validateName, validatePassword } from "./form.ts";
import { LoginPageEvents, LoginPageMessage } from "./message.ts";
import { AuthProblem, type LoginPageModel, Mode, Submission, landedOn } from "./model.ts";

type Update = Component.Update<LoginPageModel, LoginPageMessage, LoginPageEvents, {}>;

const isSubmitting = (model: LoginPageModel) => Submission.guards.Submitting(model.submission);

const emptyPassword = () => NotValidated({ value: redactPassword("") });

const settle = ($: Update, model: LoginPageModel, submission: Submission) =>
  $.set(UiStruct.evolve(model, { submission })).run(focusFirstField(model.mode));

const switchMode = (model: LoginPageModel, mode: Mode): LoginPageModel =>
  UiStruct.evolve(model, {
    mode,
    password: Predicate.isTagged(model.password, "NotValidated")
      ? emptyPassword()
      : validatePassword(mode)(model.password.value),
    submission: Submission.Idle(),
  });

const submit = ($: Update) => {
  const { model } = $;

  if (isSubmitting(model) || !isFormValid(model)) {
    return model;
  }

  const command = Mode.match(model.mode, {
    SignIn: () =>
      SignIn.make({ email: model.email.value, password: model.password.value, stopReminders: model.stopReminders }),
    RequestReset: () => RequestPasswordReset.make({ email: model.email.value }),
    ChooseNewPassword: ({ token }) => ResetPassword.make({ token, newPassword: model.password.value }),
    SignUp: () =>
      SignUp.make({
        name: model.name.value,
        email: model.email.value,
        password: model.password.value,
        stopReminders: model.stopReminders,
      }),
  });

  return $.set(UiStruct.evolve(model, { submission: Submission.Submitting() })).run(command);
};

export const update = ($: Update, message: LoginPageMessage) =>
  LoginPageMessage.match(message, {
    ChangedName: ({ value }) =>
      isSubmitting($.model)
        ? $.model
        : UiStruct.evolve($.model, { name: validateName(value), submission: Submission.Idle() }),

    ChangedEmail: ({ value }) =>
      isSubmitting($.model)
        ? $.model
        : UiStruct.evolve($.model, { email: validateEmail(value), submission: Submission.Idle() }),

    ChangedPassword: ({ value }) =>
      isSubmitting($.model)
        ? $.model
        : UiStruct.evolve($.model, { password: validatePassword($.model.mode)(value), submission: Submission.Idle() }),

    ClickedSignInMode: () => (isSubmitting($.model) ? $.model : switchMode($.model, Mode.SignIn())),

    ClickedSignUpMode: () => (isSubmitting($.model) ? $.model : switchMode($.model, Mode.SignUp())),

    SubmittedForm: () => submit($),

    ClickedSendMagicLink: () =>
      isSubmitting($.model) || !isEmailValid($.model)
        ? $.model
        : $.set(UiStruct.evolve($.model, { submission: Submission.Submitting() })).run(
            SendMagicLink.make({ email: $.model.email.value, stopReminders: $.model.stopReminders }),
          ),

    SucceededSignIn: ({ actor }) =>
      $.emit(LoginPageEvents.SucceededLogin({ actor, stopReminders: $.model.stopReminders })),

    FailedSignIn: ({ problem }) => settle($, $.model, Submission.Failed({ problem })),

    SucceededSignUp: ({ email }) => settle($, $.model, Submission.SentVerification({ email })),

    FailedSignUp: ({ problem }) => settle($, $.model, Submission.Failed({ problem })),

    SucceededSendMagicLink: ({ email }) => settle($, $.model, Submission.SentMagicLink({ email })),

    FailedSendMagicLink: ({ problem }) => settle($, $.model, Submission.Failed({ problem })),

    ChangedRoute: ({ route }) => {
      const stopped = carriesStopReminders(route) ? UiStruct.evolve($.model, { stopReminders: true }) : $.model;

      return Option.match(resetTokenOf(route), {
        onNone: () => stopped,
        onSome: (token) => UiStruct.evolve(stopped, { ...landedOn(token), password: emptyPassword() }),
      });
    },

    ClickedForgotPassword: () => (isSubmitting($.model) ? $.model : switchMode($.model, Mode.RequestReset())),

    SucceededRequestPasswordReset: ({ email }) => settle($, $.model, Submission.SentPasswordReset({ email })),

    FailedRequestPasswordReset: ({ problem }) => settle($, $.model, Submission.Failed({ problem })),

    SucceededResetPassword: () =>
      $.set(
        UiStruct.evolve($.model, {
          mode: Mode.SignIn(),
          password: emptyPassword(),
          submission: Submission.PasswordReset(),
        }),
      ).run(leaveResetPage(), focusFirstField(Mode.SignIn())),

    // A spent link cannot be retried, so the page asks for a new one.
    FailedResetPassword: ({ problem }) =>
      AuthProblem.guards.ResetLinkInvalid(problem)
        ? settle(
            $,
            UiStruct.evolve($.model, { mode: Mode.RequestReset(), password: emptyPassword() }),
            Submission.Failed({ problem }),
          )
        : settle($, $.model, Submission.Failed({ problem })),
  });
