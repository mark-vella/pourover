import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as UiSchema from "effect/ui/UiSchema";

import { Field, NotValidated } from "@pourover/ui-www/Field";

import { Password, redactPassword } from "../../domain/Password.ts";
import { ResetToken } from "../../domain/ResetToken.ts";
import * as Routes from "../../routes.ts";

/** Active form mode of the login page. */
export type Mode = typeof Mode.Type;

/** Schema for the login page's active form mode, carrying a redacted reset token when choosing a new password. */
export const Mode = UiSchema.TaggedEnum({
  SignIn: {},
  SignUp: {},
  RequestReset: {},
  ChooseNewPassword: { token: ResetToken },
});

/** Failure classification for sign-in, sign-up, magic-link, and password-reset commands. */
export type AuthProblem = typeof AuthProblem.Type;

/** Schema for authentication command failure classifications shown on the login page. */
export const AuthProblem = UiSchema.TaggedEnum({
  InvalidCredentials: {},
  EmailNotVerified: {},
  SignUpRejected: {},
  Unavailable: {},
  TooManyRequests: {},
  ResetLinkInvalid: {},
  PasswordRejected: {},
});

/** Submission lifecycle state for the login page form. */
export type Submission = typeof Submission.Type;

/** Schema for the login page's form submission lifecycle state. */
export const Submission = UiSchema.TaggedEnum({
  Idle: {},
  Submitting: {},
  Failed: { problem: AuthProblem },
  SentVerification: { email: Schema.String },
  SentMagicLink: { email: Schema.String },
  SentPasswordReset: { email: Schema.String },
  PasswordReset: {},
});

/** Login page model keeping passwords and password-reset tokens redacted from history, hydration, and DevTools records. */
export type LoginPageModel = typeof LoginPageModel.Type;

/** Schema for the login page model, with redacted password and reset-token values. */
export const LoginPageModel = Schema.Struct({
  mode: Mode,
  name: Field(Schema.String),
  email: Field(Schema.String),
  password: Field(Password),
  submission: Submission,
  stopReminders: Schema.Boolean,
});

/** Creates the default signed-out login page model in sign-in mode with empty unvalidated fields. */
export const initModel = (): LoginPageModel => ({
  mode: Mode.SignIn(),
  name: NotValidated({ value: "" }),
  email: NotValidated({ value: "" }),
  password: NotValidated({ value: redactPassword("") }),
  submission: Submission.Idle(),
  stopReminders: false,
});

/** Builds the mode and idle submission fields for landing on a password-reset link carrying `token`. */
export const landedOn = (token: ResetToken) => ({
  mode: Mode.ChooseNewPassword({ token }),
  submission: Submission.Idle(),
});

// The reset page without a token, as after a reload once the address is cleared, asks for a new link.
const withoutToken = { mode: Mode.RequestReset(), submission: Submission.Idle() };

/** Creates the initial login page model derived from `route`, preserving reminder opt-out and any reset token. */
export const initModelAt = (route: Routes.LoginPageRoute): LoginPageModel => ({
  ...initModel(),
  stopReminders: Routes.carriesStopReminders(route),
  ...Option.match(Routes.resetTokenOf(route), {
    onNone: () => (Routes.ApplicationRoute.guards.ResetPassword(route) ? withoutToken : {}),
    onSome: landedOn,
  }),
});
