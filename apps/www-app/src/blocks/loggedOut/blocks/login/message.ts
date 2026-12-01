import * as Schema from "effect/Schema";
import { defineMessageUnion } from "foldkit/message";

import { Actor } from "@pourover/auth/Identity";

import { Password } from "../../../../domain/Password.ts";
import { ResetToken } from "../../../../domain/ResetToken.ts";
import { AuthProblem } from "./model.ts";

export const Message = defineMessageUnion({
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
  InformedOfStopRemindersLink: {},
  InformedOfResetLink: { token: ResetToken },
  ClickedForgotPassword: {},
  SucceededRequestPasswordReset: { email: Schema.String },
  FailedRequestPasswordReset: { problem: AuthProblem },
  SucceededResetPassword: {},
  FailedResetPassword: { problem: AuthProblem },
  CompletedLeaveResetPage: {},
  CompletedFocusFirstField: {},
});
