import * as Schema from "effect/Schema";
import * as UiSchema from "effect/ui/UiSchema";

import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";

import { Password } from "../../domain/Password.ts";
import { LoggedInRoute } from "../../routes.ts";
import * as Model from "./model.ts";

/** Tagged union of messages handled by the account page update loop. */
export type AccountPageMessage = typeof AccountPageMessage.Type;

/** Schema for messages handled by the account page update loop. */
export const AccountPageMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: LoggedInRoute },
  SucceededLoadSignedInEmail: { maybeEmail: Schema.Option(Schema.String) },
  FailedLoadSignedInEmail: {},
  ClickedRetryLoadSignedInEmail: {},
  ChangedConfirmation: { value: Schema.String },
  SubmittedDeletion: {},
  SucceededDeleteAccount: {},
  FailedDeleteAccount: { problem: Model.Problem, commandId: ClientCommandId },
  ChangedPassword: { value: Password },
  SubmittedPassword: {},
  SucceededSignInAgain: { commandId: ClientCommandId },
  FailedSignInAgain: { commandId: ClientCommandId, problem: Model.PasswordProblem },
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
  FailedChangePassword: { problem: Model.PasswordChangeProblem },
});

/** Tagged union of parent-visible events emitted by the account page. */
export type AccountPageEvents = typeof AccountPageEvents.Type;

/** Schema for parent-visible events emitted by the account page. */
export const AccountPageEvents = UiSchema.TaggedEnum({
  LostSession: {},
  DeletedAccount: {},
});
