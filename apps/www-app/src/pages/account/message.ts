import * as Schema from "effect/Schema";

import * as UiSchema from "@effect/ui/UiSchema";

import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";

import { Password } from "../../domain/Password.ts";
import { LoggedInRoute } from "../../routes.ts";
import { PasswordChangeProblem, PasswordProblem, Problem } from "./model.ts";

export const AccountPageMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: LoggedInRoute },
  SucceededLoadSignedInEmail: { maybeEmail: Schema.Option(Schema.String) },
  FailedLoadSignedInEmail: {},
  ClickedRetryLoadSignedInEmail: {},
  ChangedConfirmation: { value: Schema.String },
  SubmittedDeletion: {},
  SucceededDeleteAccount: {},
  FailedDeleteAccount: { problem: Problem, commandId: ClientCommandId },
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

export type AccountPageMessage = typeof AccountPageMessage.Type;

export const AccountPageEvents = UiSchema.TaggedEnum({
  LostSession: {},
  DeletedAccount: {},
});

export type AccountPageEvents = typeof AccountPageEvents.Type;
