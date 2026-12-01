import * as Schema from "effect/Schema";
import { defineMessageUnion } from "foldkit/message";

import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";

import { Password } from "../../../../domain/Password.ts";
import { PasswordChangeProblem, PasswordProblem, Problem } from "./model.ts";

export const Message = defineMessageUnion({
  RequestedLoadSignedInEmail: {},
  SucceededLoadSignedInEmail: { maybeEmail: Schema.Option(Schema.String) },
  FailedLoadSignedInEmail: {},
  ClickedRetryLoadSignedInEmail: {},
  ChangedConfirmation: { value: Schema.String },
  SubmittedDeletion: {},
  SucceededDeleteAccount: {},
  FailedDeleteAccount: { problem: Problem, commandId: ClientCommandId },
  CompletedFocusPasswordField: {},
  ChangedPassword: { value: Password },
  SubmittedPassword: {},
  SucceededSignInAgain: { commandId: ClientCommandId },
  FailedSignInAgain: { commandId: ClientCommandId, problem: PasswordProblem },
  ClickedSendSignInLink: {},
  SucceededSendSignInLink: { commandId: ClientCommandId },
  FailedSendSignInLink: { commandId: ClientCommandId },
  CompletedWaitBeforeSendingLinkAgain: { commandId: ClientCommandId },
  ClickedCancelReauthentication: {},
  SucceededSignOutAfterDeletion: {},
  FailedSignOutAfterDeletion: {},
  ClickedRetrySignOut: {},
  ChangedCurrentPassword: { value: Password },
  ChangedNewPassword: { value: Password },
  SubmittedPasswordChange: {},
  SucceededChangePassword: {},
  FailedChangePassword: { problem: PasswordChangeProblem },
});
