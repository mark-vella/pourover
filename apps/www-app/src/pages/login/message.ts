import * as Schema from "effect/Schema";
import * as UiSchema from "effect/ui/UiSchema";

import { Actor } from "@pourover/auth/Identity";

import { Password } from "../../domain/Password.ts";
import { LoginPageRoute } from "../../routes.ts";
import { AuthProblem } from "./model.ts";

/** Tagged union of messages handled by the login page update loop. */
export type LoginPageMessage = typeof LoginPageMessage.Type;

/** Schema for messages handled by the login page update loop. */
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

/** Tagged union of parent-visible events emitted by the login page. */
export type LoginPageEvents = typeof LoginPageEvents.Type;

/** Schema for parent-visible events emitted by the login page. */
export const LoginPageEvents = UiSchema.TaggedEnum({
  SucceededLogin: { actor: Actor, stopReminders: Schema.Boolean },
});
