import { clsx } from "clsx";
import * as Array from "effect/Array";
import * as Redacted from "effect/Redacted";

import type * as Html from "@effect/ui/html/Html";
import type * as Renderer from "@effect/ui/Renderer";

import { Button } from "@pourover/ui-www/Button";
import { type Field, isInvalid, match } from "@pourover/ui-www/Field";
import { Input } from "@pourover/ui-www/Input";

import { MINIMUM_PASSWORD_LENGTH, redactPassword } from "../../domain/Password.ts";
import { ApplicationRoute } from "../../routes.ts";
import { EmailField, NameField, PasswordField } from "./command.ts";
import { isEmailValid, isFormValid } from "./form.ts";
import { LoginPageMessage } from "./message.ts";
import { AuthProblem, type LoginPageModel, Mode, Submission } from "./model.ts";

type H = Html.H<LoginPageMessage>;

const fieldBorderClass = <A>(field: Field<A>) =>
  match(field, {
    onNotValidated: () => "border-gray-300",
    onValidating: () => "border-blue-300",
    onValid: () => "border-green-500",
    onInvalid: () => "border-red-500",
  });

type FieldViewConfig<A> = Readonly<{
  id: string;
  ref: Renderer.Ref<HTMLInputElement>;
  labelText: string;
  field: Field<A>;
  value: string;
  onUpdate: (value: string) => LoginPageMessage;
  type: "text" | "email" | "password";
  placeholder: string;
  isDisabled: boolean;
}>;

const FieldView = <A>(
  h: H,
  { id, ref, labelText, field, value, onUpdate, type, placeholder, isDisabled }: FieldViewConfig<A>,
) => {
  const input = Input(h, {
    id,
    type,
    value,
    placeholder,
    onInput: onUpdate,
    isDisabled,
    isInvalid: isInvalid(field),
    hasDescription: isInvalid(field),
  });

  return h.div.children(
    h.div.class("flex items-center gap-2 mb-1").children(
      input.label(h.label).class("block text-sm font-medium text-gray-700").children(labelText),
      match(field, {
        onNotValidated: () => null,
        onValidating: () => h.span.class("text-blue-600 text-sm").children("..."),
        onValid: () => h.span.class("text-green-600 text-sm").children("✓"),
        onInvalid: () => null,
      }),
    ),
    input.input
      .ref(ref)
      .class(
        clsx(
          "w-full px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500",
          fieldBorderClass(field),
        ),
      ),
    match(field, {
      onNotValidated: () => null,
      onValidating: () => null,
      onValid: () => null,
      onInvalid: ({ errors }) =>
        input.description(h.div).class("text-red-600 text-sm mt-1").children(Array.headNonEmpty(errors)),
    }),
  );
};

const problemText = (problem: AuthProblem): string =>
  AuthProblem.match(problem, {
    InvalidCredentials: () => "Invalid email or password",
    EmailNotVerified: () => "Verify your email first. We sent you a new link.",
    SignUpRejected: () => "Check your name, email and password",
    Unavailable: () => "Sign-in is unavailable right now. Try again in a moment.",
    TooManyRequests: () => "Too many attempts from this network. Wait a minute, then try again.",
    ResetLinkInvalid: () => "That reset link has expired or was already used. Ask for a new one below.",
    PasswordRejected: () => `Choose a password of ${MINIMUM_PASSWORD_LENGTH} to 128 characters`,
  });

const Notice = (h: H, text: string, tone: "info" | "error") =>
  h.div
    .attr("role", tone === "error" ? "alert" : "status")
    .class(
      clsx(
        "mb-6 p-3 border rounded-lg text-sm",
        tone === "error" ? "bg-red-50 border-red-200 text-red-700" : "bg-blue-50 border-blue-200 text-blue-700",
      ),
    )
    .children(text);

const SubmissionNotice = (h: H, model: LoginPageModel) =>
  Submission.match(model.submission, {
    Idle: () => null,
    Submitting: () => null,
    Failed: ({ problem }) => Notice(h, problemText(problem), "error"),
    SentVerification: ({ email }) => Notice(h, `Check ${email} for a link to verify your account.`, "info"),
    SentMagicLink: ({ email }) => Notice(h, `Check ${email} for a sign-in link.`, "info"),
    SentPasswordReset: ({ email }) =>
      Notice(
        h,
        `If ${email} has an account with a password, we sent it a link to choose a new one. The link works for 30 minutes.`,
        "info",
      ),
    PasswordReset: () =>
      Notice(h, "Your password is changed, and every device was signed out. Sign in with your new password.", "info"),
  });

const submitLabel = (model: LoginPageModel): string => {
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

const ModeSwitchButton = (h: H, onClick: LoginPageMessage, label: string, isDisabled: boolean) =>
  h.button
    .attr("type", "button")
    .on("click", onClick)
    .disabled(isDisabled)
    .class(clsx("text-blue-700", isDisabled ? "opacity-50 cursor-not-allowed" : "hover:underline"))
    .children(label);

const BackToSignIn = (h: H, isSubmitting: boolean) =>
  h.p
    .class("mt-6 text-center text-gray-600")
    .children("Remembered it? ", ModeSwitchButton(h, LoginPageMessage.ClickedSignInMode(), "Sign in", isSubmitting));

const ModeIntro = (h: H, mode: Mode) =>
  Mode.match(mode, {
    SignIn: () => null,
    SignUp: () => null,
    RequestReset: () =>
      h.p
        .class("mb-6 text-gray-600")
        .children("Enter your email address and we will send you a link to choose a new password."),
    ChooseNewPassword: () =>
      h.p
        .class("mb-6 text-gray-600")
        .children("Choose a new password. Every device signed in to your account will be signed out."),
  });

const ModeSwitch = (h: H, mode: Mode, isSubmitting: boolean) =>
  Mode.match(mode, {
    SignIn: () =>
      h.div
        .class("mt-6 space-y-3 text-center text-gray-600")
        .children(
          h.p.children(
            ModeSwitchButton(h, LoginPageMessage.ClickedForgotPassword(), "Forgot your password?", isSubmitting),
          ),
          h.p.children(
            "New here? ",
            ModeSwitchButton(h, LoginPageMessage.ClickedSignUpMode(), "Create an account", isSubmitting),
          ),
        ),
    SignUp: () =>
      h.p
        .class("mt-6 text-center text-gray-600")
        .children(
          "Already have an account? ",
          ModeSwitchButton(h, LoginPageMessage.ClickedSignInMode(), "Sign in", isSubmitting),
        ),
    RequestReset: () => BackToSignIn(h, isSubmitting),
    ChooseNewPassword: () => BackToSignIn(h, isSubmitting),
  });

export const view = (h: H, model: LoginPageModel) => {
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
    ? null
    : FieldView(h, {
        id: "email",
        ref: EmailField,
        labelText: "Email",
        field: model.email,
        value: model.email.value,
        onUpdate: (value) => LoginPageMessage.ChangedEmail({ value }),
        type: "email",
        placeholder: "you@example.com",
        isDisabled: isSubmitting,
      });

  const passwordField = Mode.guards.RequestReset(model.mode)
    ? null
    : FieldView(h, {
        id: "password",
        ref: PasswordField,
        labelText: Mode.guards.ChooseNewPassword(model.mode) ? "New password" : "Password",
        field: model.password,
        value: Redacted.value(model.password.value),
        onUpdate: (value) => LoginPageMessage.ChangedPassword({ value: redactPassword(value) }),
        type: "password",
        placeholder: Mode.guards.SignIn(model.mode)
          ? "Enter your password"
          : `At least ${MINIMUM_PASSWORD_LENGTH} characters`,
        isDisabled: isSubmitting,
      });

  const nameField = Mode.guards.SignUp(model.mode)
    ? FieldView(h, {
        id: "name",
        ref: NameField,
        labelText: "Name",
        field: model.name,
        value: model.name.value,
        onUpdate: (value) => LoginPageMessage.ChangedName({ value }),
        type: "text",
        placeholder: "Your name",
        isDisabled: isSubmitting,
      })
    : null;

  const magicLink = Mode.guards.SignIn(model.mode)
    ? Button(h, { isDisabled: !canSendMagicLink, onClick: LoginPageMessage.ClickedSendMagicLink() })
        .class(
          clsx(
            "w-full py-3 font-medium rounded-lg border transition",
            canSendMagicLink
              ? "border-blue-500 text-blue-600 hover:bg-blue-50 cursor-pointer"
              : "border-gray-300 text-gray-400 cursor-not-allowed",
          ),
        )
        .children("Email me a sign-in link")
    : null;

  return h.div.class("max-w-md mx-auto px-4").children(
    h.div.class("bg-white rounded-xl shadow-lg p-8").children(
      h.h1.class("text-3xl font-bold text-gray-800 text-center mb-8").children(heading),
      ModeIntro(h, model.mode),
      SubmissionNotice(h, model),
      h.form
        .class("space-y-6")
        .on("submit", LoginPageMessage.SubmittedForm())
        .children(
          nameField,
          emailField,
          passwordField,
          Button(h, { type: "submit", isDisabled: !canSubmit })
            .class(buttonClass(canSubmit))
            .children(submitLabel(model)),
          magicLink,
        ),
      ModeSwitch(h, model.mode, isSubmitting),
      h.div
        .class("mt-6 text-center")
        .children(
          h.span.class("text-gray-600").children("Back to "),
          h.a.attr("href", ApplicationRoute.Home.href()).class("text-blue-700 hover:underline").children("Home"),
        ),
    ),
  );
};
