import * as Predicate from "effect/Predicate";
import { NotValidated } from "foldkit/fieldValidation";
import { modifyFields } from "foldkit/struct";

import { redactPassword } from "../../../../domain/Password.ts";
import { LoginBlock } from "./block.ts";
import {
  FocusFirstField,
  LeaveResetPage,
  RequestPasswordReset,
  ResetPassword,
  SendMagicLink,
  SignIn,
  SignUp,
} from "./command.ts";
import { LoginComposition } from "./composition.ts";
import { isEmailValid, isFormValid, validateEmail, validateName, validatePassword } from "./form.ts";
import { landedOn } from "./init.ts";
import { AuthProblem, Mode, type Model, Submission } from "./model.ts";
import { OutMessage } from "./outMessage.ts";

const { makeFieldsStep, makeNoopStep, makeOutMessageStep } = LoginBlock;

const isSubmitting = (model: Model) => Submission.guards.Submitting(model.submission);

const unlessSubmitting =
  <Message, Result>(step: (model: Model, message: Message) => Result) =>
  (model: Model, message: Message): Result | { readonly model: Model } =>
    isSubmitting(model) ? { model } : step(model, message);

const firstFieldId = (mode: Mode): string =>
  Mode.match(mode, {
    SignIn: () => "email",
    SignUp: () => "name",
    RequestReset: () => "email",
    ChooseNewPassword: () => "password",
  });

const emptyPassword = () => NotValidated({ value: redactPassword("") });

const settle = (model: Model, submission: typeof Submission.Type) => ({
  model: modifyFields(model, { submission: () => submission }),
  commands: [FocusFirstField({ id: firstFieldId(model.mode) })],
});

const switchMode = (mode: Mode) =>
  makeFieldsStep((model) => ({
    mode: () => mode,
    password: () =>
      Predicate.isTagged(model.password, "NotValidated")
        ? NotValidated({ value: redactPassword("") })
        : validatePassword(mode)(model.password.value),
    submission: () => Submission.Idle(),
  }));

export const update = LoginComposition.makeUpdate({
  ChangedName: unlessSubmitting(
    makeFieldsStep.fromMessage(({ value }) => ({
      name: () => validateName(value),
      submission: () => Submission.Idle(),
    })),
  ),

  ChangedEmail: unlessSubmitting(
    makeFieldsStep.fromMessage(({ value }) => ({
      email: () => validateEmail(value),
      submission: () => Submission.Idle(),
    })),
  ),

  ChangedPassword: unlessSubmitting(
    makeFieldsStep((model, { value }) => ({
      password: () => validatePassword(model.mode)(value),
      submission: () => Submission.Idle(),
    })),
  ),

  ClickedSignInMode: unlessSubmitting(switchMode(Mode.SignIn())),

  ClickedSignUpMode: unlessSubmitting(switchMode(Mode.SignUp())),

  SubmittedForm: (model) => {
    if (isSubmitting(model) || !isFormValid(model)) {
      return { model };
    }

    const command = Mode.match(model.mode, {
      SignIn: () =>
        SignIn({ email: model.email.value, password: model.password.value, stopReminders: model.stopReminders }),
      RequestReset: () => RequestPasswordReset({ email: model.email.value }),
      ChooseNewPassword: ({ token }) => ResetPassword({ token, newPassword: model.password.value }),
      SignUp: () =>
        SignUp({
          name: model.name.value,
          email: model.email.value,
          password: model.password.value,
          stopReminders: model.stopReminders,
        }),
    });

    return {
      model: modifyFields(model, { submission: () => Submission.Submitting() }),
      commands: [command],
    };
  },

  ClickedSendMagicLink: (model) => {
    if (isSubmitting(model) || !isEmailValid(model)) {
      return { model };
    }

    return {
      model: modifyFields(model, { submission: () => Submission.Submitting() }),
      commands: [SendMagicLink({ email: model.email.value, stopReminders: model.stopReminders })],
    };
  },

  SucceededSignIn: makeOutMessageStep(({ stopReminders }, { actor }) =>
    OutMessage.SucceededLogin({ actor, stopReminders }),
  ),

  FailedSignIn: (model, { problem }) => settle(model, Submission.Failed({ problem })),

  SucceededSignUp: (model, { email }) => settle(model, Submission.SentVerification({ email })),

  FailedSignUp: (model, { problem }) => settle(model, Submission.Failed({ problem })),

  SucceededSendMagicLink: (model, { email }) => settle(model, Submission.SentMagicLink({ email })),

  FailedSendMagicLink: (model, { problem }) => settle(model, Submission.Failed({ problem })),

  InformedOfStopRemindersLink: makeFieldsStep(() => ({ stopReminders: () => true })),

  InformedOfResetLink: (model, { token }) => {
    const { mode, submission } = landedOn(token);

    return { model: modifyFields(model, { mode: () => mode, submission: () => submission, password: emptyPassword }) };
  },

  ClickedForgotPassword: unlessSubmitting(switchMode(Mode.RequestReset())),

  SucceededRequestPasswordReset: (model, { email }) => settle(model, Submission.SentPasswordReset({ email })),

  FailedRequestPasswordReset: (model, { problem }) => settle(model, Submission.Failed({ problem })),

  SucceededResetPassword: (model) => ({
    model: modifyFields(model, {
      mode: () => Mode.SignIn(),
      password: emptyPassword,
      submission: () => Submission.PasswordReset(),
    }),
    commands: [LeaveResetPage(), FocusFirstField({ id: firstFieldId(Mode.SignIn()) })],
  }),

  // A spent link cannot be retried, so the page asks for a new one.
  FailedResetPassword: (model, { problem }) =>
    AuthProblem.guards.ResetLinkInvalid(problem)
      ? settle(
          modifyFields(model, { mode: () => Mode.RequestReset(), password: emptyPassword }),
          Submission.Failed({ problem }),
        )
      : settle(model, Submission.Failed({ problem })),

  CompletedLeaveResetPage: makeNoopStep(),

  CompletedFocusFirstField: makeNoopStep(),
});
