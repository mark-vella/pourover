import { clsx } from "clsx";
import * as Array from "effect/Array";
import * as Redacted from "effect/Redacted";
import { FieldValidation } from "foldkit";
import type { Field } from "foldkit/fieldValidation";
import type { Html } from "foldkit/html";

import { Button, Input } from "@foldkit/ui";

import { MINIMUM_PASSWORD_LENGTH, redactPassword } from "../../../../domain/Password.ts";
import { homeRouter } from "../../../../route.ts";
import { LoginComposition, type LoginViewBuilder } from "./composition.ts";
import { isEmailValid, isFormValid } from "./form.ts";
import { Message } from "./message.ts";
import { AuthProblem, Mode, type Model, Submission } from "./model.ts";

const fieldToBorderClass = (field: Field<unknown>) =>
  FieldValidation.match(field, {
    onNotValidated: () => "border-gray-300",
    onValidating: () => "border-blue-300",
    onValid: () => "border-green-500",
    onInvalid: () => "border-red-500",
  });

type FieldViewConfig = Readonly<{
  id: string;
  labelText: string;
  field: Field<unknown>;
  value: string;
  onUpdate: (value: string) => typeof Message.Type;
  type: "text" | "email" | "password";
  placeholder: string;
  isDisabled: boolean;
}>;

const fieldView = (
  { id, labelText, field, value, onUpdate, type, placeholder, isDisabled }: FieldViewConfig,
  h: LoginViewBuilder,
): Html => {
  const inputClass = clsx(
    "w-full px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500",
    fieldToBorderClass(field),
  );

  return Input.view(
    {
      id,
      type,
      value,
      placeholder,
      onInput: onUpdate,
      isDisabled,
      isInvalid: FieldValidation.isInvalid(field),
      hasDescription: FieldValidation.isInvalid(field),
      toView: (attributes) =>
        h.div(
          [],
          [
            h.div(
              [h.Class("flex items-center gap-2 mb-1")],
              [
                h.label([...attributes.label, h.Class("block text-sm font-medium text-gray-700")], [labelText]),
                FieldValidation.match(field, {
                  onNotValidated: () => h.empty,
                  onValidating: () => h.span([h.Class("text-blue-600 text-sm")], ["..."]),
                  onValid: () => h.span([h.Class("text-green-600 text-sm")], ["✓"]),
                  onInvalid: () => h.empty,
                }),
              ],
            ),
            h.input([...attributes.input, h.Class(inputClass)]),
            FieldValidation.match(field, {
              onNotValidated: () => h.empty,
              onValidating: () => h.empty,
              onValid: () => h.empty,
              onInvalid: ({ errors }) =>
                h.div([...attributes.description, h.Class("text-red-600 text-sm mt-1")], [Array.headNonEmpty(errors)]),
            }),
          ],
        ),
    },
    h,
  );
};

const problemText = (problem: typeof AuthProblem.Type): string =>
  AuthProblem.match(problem, {
    InvalidCredentials: () => "Invalid email or password",
    EmailNotVerified: () => "Verify your email first. We sent you a new link.",
    SignUpRejected: () => "Check your name, email and password",
    Unavailable: () => "Sign-in is unavailable right now. Try again in a moment.",
    TooManyRequests: () => "Too many attempts from this network. Wait a minute, then try again.",
    ResetLinkInvalid: () => "That reset link has expired or was already used. Ask for a new one below.",
    PasswordRejected: () => `Choose a password of ${MINIMUM_PASSWORD_LENGTH} to 128 characters`,
  });

const notice = (text: string, tone: "info" | "error", h: LoginViewBuilder): Html =>
  h.div(
    [
      h.Role(tone === "error" ? "alert" : "status"),
      h.Class(
        clsx(
          "mb-6 p-3 border rounded-lg text-sm",
          tone === "error" ? "bg-red-50 border-red-200 text-red-700" : "bg-blue-50 border-blue-200 text-blue-700",
        ),
      ),
    ],
    [text],
  );

const submissionNotice = (model: Model, h: LoginViewBuilder): Html =>
  Submission.match(model.submission, {
    Idle: () => h.empty,
    Submitting: () => h.empty,
    Failed: ({ problem }) => notice(problemText(problem), "error", h),
    SentVerification: ({ email }) => notice(`Check ${email} for a link to verify your account.`, "info", h),
    SentMagicLink: ({ email }) => notice(`Check ${email} for a sign-in link.`, "info", h),
    SentPasswordReset: ({ email }) =>
      notice(
        `If ${email} has an account with a password, we sent it a link to choose a new one. The link works for 30 minutes.`,
        "info",
        h,
      ),
    PasswordReset: () =>
      notice("Your password is changed, and every device was signed out. Sign in with your new password.", "info", h),
  });

const submitLabel = (model: Model): string => {
  const isSubmitting = Submission.guards.Submitting(model.submission);

  return Mode.match(model.mode, {
    SignIn: () => (isSubmitting ? "Signing in..." : "Sign In"),
    SignUp: () => (isSubmitting ? "Creating account..." : "Create Account"),
    RequestReset: () => (isSubmitting ? "Sending..." : "Email me a reset link"),
    ChooseNewPassword: () => (isSubmitting ? "Saving..." : "Set new password"),
  });
};

const buttonClass = (isEnabled: boolean) =>
  clsx(
    "w-full py-3 font-medium rounded-lg transition",
    isEnabled
      ? "bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
      : "bg-gray-300 text-gray-500 cursor-not-allowed",
  );

const modeSwitchButton = (
  onClick: typeof Message.Type,
  label: string,
  isDisabled: boolean,
  h: LoginViewBuilder,
): Html =>
  h.button(
    [
      h.Type("button"),
      h.OnClick(onClick),
      h.Disabled(isDisabled),
      h.Class(clsx("text-blue-700", isDisabled ? "opacity-50 cursor-not-allowed" : "hover:underline")),
    ],
    [label],
  );

const backToSignIn = (isSubmitting: boolean, h: LoginViewBuilder): Html =>
  h.p(
    [h.Class("mt-6 text-center text-gray-600")],
    ["Remembered it? ", modeSwitchButton(Message.ClickedSignInMode(), "Sign in", isSubmitting, h)],
  );

const modeIntro = (mode: Mode, h: LoginViewBuilder): Html =>
  Mode.match(mode, {
    SignIn: () => h.empty,
    SignUp: () => h.empty,
    RequestReset: () =>
      h.p(
        [h.Class("mb-6 text-gray-600")],
        ["Enter your email address and we will send you a link to choose a new password."],
      ),
    ChooseNewPassword: () =>
      h.p(
        [h.Class("mb-6 text-gray-600")],
        ["Choose a new password. Every device signed in to your account will be signed out."],
      ),
  });

const modeSwitch = (model: Model, isSubmitting: boolean, h: LoginViewBuilder): Html =>
  Mode.match(model.mode, {
    SignIn: () =>
      h.div(
        [h.Class("mt-6 space-y-3 text-center text-gray-600")],
        [
          h.p([], [modeSwitchButton(Message.ClickedForgotPassword(), "Forgot your password?", isSubmitting, h)]),
          h.p([], ["New here? ", modeSwitchButton(Message.ClickedSignUpMode(), "Create an account", isSubmitting, h)]),
        ],
      ),
    SignUp: () =>
      h.p(
        [h.Class("mt-6 text-center text-gray-600")],
        ["Already have an account? ", modeSwitchButton(Message.ClickedSignInMode(), "Sign in", isSubmitting, h)],
      ),
    RequestReset: () => backToSignIn(isSubmitting, h),
    ChooseNewPassword: () => backToSignIn(isSubmitting, h),
  });

export const view = LoginComposition.makeView((model, h) => {
  const isSubmitting = Submission.guards.Submitting(model.submission);
  const canSubmit = isFormValid(model) && !isSubmitting;
  const canSendMagicLink = isEmailValid(model) && !isSubmitting;

  const heading = Mode.match(model.mode, {
    SignIn: () => "Sign In",
    SignUp: () => "Create Account",
    RequestReset: () => "Reset your password",
    ChooseNewPassword: () => "Choose a new password",
  });

  const emailField = Mode.guards.ChooseNewPassword(model.mode)
    ? h.empty
    : fieldView(
        {
          id: "email",
          labelText: "Email",
          field: model.email,
          value: model.email.value,
          onUpdate: (value) => Message.ChangedEmail({ value }),
          type: "email",
          placeholder: "you@example.com",
          isDisabled: isSubmitting,
        },
        h,
      );

  const passwordField = Mode.guards.RequestReset(model.mode)
    ? h.empty
    : fieldView(
        {
          id: "password",
          labelText: Mode.guards.ChooseNewPassword(model.mode) ? "New password" : "Password",
          field: model.password,
          value: Redacted.value(model.password.value),
          onUpdate: (value) => Message.ChangedPassword({ value: redactPassword(value) }),
          type: "password",
          placeholder: Mode.guards.SignIn(model.mode)
            ? "Enter your password"
            : `At least ${MINIMUM_PASSWORD_LENGTH} characters`,
          isDisabled: isSubmitting,
        },
        h,
      );

  const nameField = Mode.match(model.mode, {
    SignIn: () => h.empty,
    RequestReset: () => h.empty,
    ChooseNewPassword: () => h.empty,
    SignUp: () =>
      fieldView(
        {
          id: "name",
          labelText: "Name",
          field: model.name,
          value: model.name.value,
          onUpdate: (value) => Message.ChangedName({ value }),
          type: "text",
          placeholder: "Your name",
          isDisabled: isSubmitting,
        },
        h,
      ),
  });

  const magicLink = Mode.match(model.mode, {
    SignIn: () =>
      Button.view(
        {
          isDisabled: !canSendMagicLink,
          onClick: Message.ClickedSendMagicLink(),
          toView: (attributes) =>
            h.button(
              [
                ...attributes.button,
                h.Class(
                  clsx(
                    "w-full py-3 font-medium rounded-lg border transition",
                    canSendMagicLink
                      ? "border-blue-500 text-blue-600 hover:bg-blue-50 cursor-pointer"
                      : "border-gray-300 text-gray-400 cursor-not-allowed",
                  ),
                ),
              ],
              ["Email me a sign-in link"],
            ),
        },
        h,
      ),
    SignUp: () => h.empty,
    RequestReset: () => h.empty,
    ChooseNewPassword: () => h.empty,
  });

  return h.div(
    [h.Class("max-w-md mx-auto px-4")],
    [
      h.div(
        [h.Class("bg-white rounded-xl shadow-lg p-8")],
        [
          h.h1([h.Class("text-3xl font-bold text-gray-800 text-center mb-8")], [heading]),
          modeIntro(model.mode, h),
          submissionNotice(model, h),
          h.form(
            [h.Class("space-y-6"), h.OnSubmit(Message.SubmittedForm())],
            [
              nameField,
              emailField,
              passwordField,
              Button.view(
                {
                  type: "submit",
                  isDisabled: !canSubmit,
                  toView: (attributes) =>
                    h.button([...attributes.button, h.Class(buttonClass(canSubmit))], [submitLabel(model)]),
                },
                h,
              ),
              magicLink,
            ],
          ),
          modeSwitch(model, isSubmitting, h),
          h.div(
            [h.Class("mt-6 text-center")],
            [
              h.span([h.Class("text-gray-600")], ["Back to "]),
              h.a([h.Href(homeRouter()), h.Class("text-blue-700 hover:underline")], ["Home"]),
            ],
          ),
        ],
      ),
    ],
  );
});
