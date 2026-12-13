import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as UiSchema from "@effect/ui/UiSchema";

import { Field, NotValidated } from "@pourover/ui-www/Field";

import { Password, redactPassword } from "../../domain/Password.ts";
import { ResetToken } from "../../domain/ResetToken.ts";
import { ApplicationRoute, type LoginPageRoute, carriesStopReminders, resetTokenOf } from "../../routes.ts";

export const Mode = UiSchema.TaggedEnum({
  SignIn: {},
  SignUp: {},
  RequestReset: {},
  ChooseNewPassword: { token: ResetToken },
});

export type Mode = typeof Mode.Type;

export const AuthProblem = UiSchema.TaggedEnum({
  InvalidCredentials: {},
  EmailNotVerified: {},
  SignUpRejected: {},
  Unavailable: {},
  TooManyRequests: {},
  ResetLinkInvalid: {},
  PasswordRejected: {},
});

export type AuthProblem = typeof AuthProblem.Type;

export const Submission = UiSchema.TaggedEnum({
  Idle: {},
  Submitting: {},
  Failed: { problem: AuthProblem },
  SentVerification: { email: Schema.String },
  SentMagicLink: { email: Schema.String },
  SentPasswordReset: { email: Schema.String },
  PasswordReset: {},
});

export type Submission = typeof Submission.Type;

/** The page's state. The password, and a reset link's token in `mode`, are `Schema.Redacted`, so no history entry, hydration or DevTools record holds them. */
export const LoginPageModel = Schema.Struct({
  mode: Mode,
  name: Field(Schema.String),
  email: Field(Schema.String),
  password: Field(Password),
  submission: Submission,
  stopReminders: Schema.Boolean,
});

export type LoginPageModel = typeof LoginPageModel.Type;

export const initModel = (): LoginPageModel => ({
  mode: Mode.SignIn(),
  name: NotValidated({ value: "" }),
  email: NotValidated({ value: "" }),
  password: NotValidated({ value: redactPassword("") }),
  submission: Submission.Idle(),
  stopReminders: false,
});

/** A link's token opens the new-password form. Whether it is still live, only the reset itself finds out. */
export const landedOn = (token: ResetToken) => ({
  mode: Mode.ChooseNewPassword({ token }),
  submission: Submission.Idle(),
});

/** The reset page without a token, as after a reload once the address is cleared, asks for a new link. */
const withoutToken = { mode: Mode.RequestReset(), submission: Submission.Idle() };

/** The page as an address opens it. */
export const initModelAt = (route: LoginPageRoute): LoginPageModel => ({
  ...initModel(),
  stopReminders: carriesStopReminders(route),
  ...Option.match(resetTokenOf(route), {
    onNone: () => (ApplicationRoute.guards.ResetPassword(route) ? withoutToken : {}),
    onSome: landedOn,
  }),
});
