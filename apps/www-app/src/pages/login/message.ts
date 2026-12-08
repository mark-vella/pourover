import * as Schema from "effect/Schema";

import * as UiSchema from "@effect/ui/UiSchema";

import { Actor } from "@pourover/auth/Identity";

import { Password } from "../../domain/Password.ts";
import { LoginPageRoute } from "../../routes.ts";
import { AuthProblem } from "./model.ts";

export const LoginPageMessage = UiSchema.TaggedEnum({
  ChangedName: { value: Schema.String },
  ChangedEmail: { value: Schema.String },
  ChangedPassword: { value: Password },
  ClickedSignInMode: {},
  ClickedSignUpMode: {},
  SubmittedForm: {},
  ClickedSendMagicLink: {},
  SucceededSignIn: { actor: Actor },
  FailedSignIn: { problem: AuthProblem },
  SucceededSignUp: { email: Schema.String },
  FailedSignUp: { problem: AuthProblem },
  SucceededSendMagicLink: { email: Schema.String },
  FailedSendMagicLink: { problem: AuthProblem },
  ChangedRoute: { route: LoginPageRoute },
  ClickedForgotPassword: {},
  SucceededRequestPasswordReset: { email: Schema.String },
  FailedRequestPasswordReset: { problem: AuthProblem },
  SucceededResetPassword: {},
  FailedResetPassword: { problem: AuthProblem },
});

export type LoginPageMessage = typeof LoginPageMessage.Type;

export const LoginPageEvents = UiSchema.TaggedEnum({
  SucceededLogin: { actor: Actor, stopReminders: Schema.Boolean },
});

export type LoginPageEvents = typeof LoginPageEvents.Type;
