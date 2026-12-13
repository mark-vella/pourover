import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as UiSchema from "effect/ui/UiSchema";
import * as UiStruct from "effect/ui/UiStruct";

import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { UserId } from "@pourover/onboarding/UserId";

import * as PasswordDomain from "../../domain/Password.ts";
import * as Routes from "../../routes.ts";

/** Loading state for the signed-in client's email address on the account page. */
export type Identity = typeof Identity.Type;

/** Schema for the signed-in client's email loading state. */
export const Identity = UiSchema.TaggedEnum({
  NotLoaded: {},
  Loading: {},
  Loaded: { email: Schema.String },
  Unavailable: {},
});

/** Failure classification for an account-deletion attempt. */
export type Problem = typeof Problem.Type;

/** Schema for account-deletion failure classifications. */
export const Problem = UiSchema.TaggedEnum({
  Forbidden: {},
  ReauthenticationRequired: {},
  SignedOut: {},
  Unavailable: {},
});

/** Failure classification when confirming identity with a password before account deletion. */
export type PasswordProblem = typeof PasswordProblem.Type;

/** Schema for password reauthentication failure classifications. */
export const PasswordProblem = UiSchema.TaggedEnum({
  Wrong: {},
  Unverified: {},
  Unchecked: {},
});

/** Reauthentication sub-state while confirming identity before account deletion. */
export type Reauthentication = typeof Reauthentication.Type;

/** Schema for the reauthentication sub-state before account deletion. */
export const Reauthentication = UiSchema.TaggedEnum({
  Asked: {},
  TookTooLong: {},
  CheckingPassword: {},
  RefusedPassword: { problem: PasswordProblem },
  SendingLink: {},
  SentLink: {},
  LinkNotSent: {},
});

/** Cooldown state for resending a reauthentication sign-in link. */
export type SignInLink = typeof SignInLink.Type;

/** Schema for the reauthentication sign-in link resend state. */
export const SignInLink = UiSchema.TaggedEnum({
  NotSent: {},
  CoolingDown: {},
  Resendable: {},
});

/** State machine for client-initiated account deletion and post-deletion sign-out. */
export type Deletion = typeof Deletion.Type;

/** Schema for the account-deletion state machine. */
export const Deletion = UiSchema.TaggedEnum({
  Idle: {},
  LinkExpired: {},
  Deleting: {},
  DeletingAfterSignIn: {},
  Resending: {},
  Refused: {},
  Unconfirmed: { commandId: ClientCommandId },
  Reauthenticating: { commandId: ClientCommandId, reauthentication: Reauthentication, link: SignInLink },
  SigningOut: {},
  SignOutFailed: {},
});

/** Failure classification for changing the signed-in client's password. */
export type PasswordChangeProblem = typeof PasswordChangeProblem.Type;

/** Schema for password-change failure classifications. */
export const PasswordChangeProblem = UiSchema.TaggedEnum({
  Wrong: {},
  NoPassword: {},
  Rejected: {},
  TooManyRequests: {},
  SignedOut: {},
  Unavailable: {},
});

/** State machine for the account page's password-change form. */
export type PasswordChange = typeof PasswordChange.Type;

/** Schema for the account page's password-change state machine. */
export const PasswordChange = UiSchema.TaggedEnum({
  Idle: {},
  Changing: {},
  Changed: {},
  Failed: { problem: PasswordChangeProblem },
});

/** Account page model keeping all three password fields redacted from history, hydration, and DevTools records. */
export type AccountPageModel = typeof AccountPageModel.Type;

/** Schema for the account page model, with redacted password fields. */
export const AccountPageModel = Schema.Struct({
  userId: UserId,
  route: Routes.LoggedInRoute,
  identity: Identity,
  confirmation: Schema.String,
  password: PasswordDomain.Password,
  deletion: Deletion,
  currentPassword: PasswordDomain.Password,
  newPassword: PasswordDomain.Password,
  passwordChange: PasswordChange,
});

/** Creates the initial account page model for `userId` at `route`, surfacing an expired-link notice if present. */
export const initModel = (userId: UserId, route: Routes.LoggedInRoute): AccountPageModel => ({
  userId,
  route,
  identity: Identity.NotLoaded(),
  confirmation: "",
  password: PasswordDomain.redactPassword(""),
  deletion: Routes.linkExpired(route) ? Deletion.LinkExpired() : Deletion.Idle(),
  currentPassword: PasswordDomain.redactPassword(""),
  newPassword: PasswordDomain.redactPassword(""),
  passwordChange: PasswordChange.Idle(),
});

/** Reports whether `route` is the account page, where signed-in identity loading is permitted. */
export const showsAccount = Routes.ApplicationRoute.guards.Account;

const isLoadable = Identity.isAnyOf(["NotLoaded", "Unavailable"]);

/** Transitions the model into identity loading when no load is in flight or already completed. */
export const startLoading = (model: AccountPageModel): Option.Option<AccountPageModel> =>
  isLoadable(model.identity) ? Option.some(UiStruct.evolve(model, { identity: Identity.Loading() })) : Option.none();

const isOpen = Deletion.isAnyOf(["Idle", "LinkExpired", "Refused", "Unconfirmed"]);

const isConfirmed = (model: AccountPageModel): boolean =>
  Identity.guards.Loaded(model.identity) &&
  String.toLowerCase(String.trim(model.confirmation)) === String.toLowerCase(model.identity.email);

/** Reports whether the typed confirmation matches the loaded email and no deletion is already in flight. */
export const canDelete = (model: AccountPageModel): boolean => isOpen(model.deletion) && isConfirmed(model);

const isAwaitingReauthentication = Reauthentication.isAnyOf(["CheckingPassword", "SendingLink"]);

const isAskingToConfirm = (deletion: Deletion): boolean =>
  Deletion.guards.Reauthenticating(deletion) && !isAwaitingReauthentication(deletion.reauthentication);

/** Reports whether the client may request a reauthentication sign-in link right now. */
export const canSendSignInLink = (model: AccountPageModel): boolean =>
  isAskingToConfirm(model.deletion) &&
  Deletion.guards.Reauthenticating(model.deletion) &&
  !SignInLink.guards.CoolingDown(model.deletion.link);

/** Reports whether the password-change form has valid inputs and is not currently submitting. */
export const canChangePassword = (model: AccountPageModel): boolean =>
  !PasswordChange.guards.Changing(model.passwordChange) &&
  Redacted.value(model.currentPassword) !== "" &&
  Redacted.value(model.newPassword).length >= PasswordDomain.MINIMUM_PASSWORD_LENGTH;

/** Reports whether the client may submit the reauthentication password form right now. */
export const canSignInAgain = (model: AccountPageModel): boolean =>
  isAskingToConfirm(model.deletion) && Redacted.value(model.password) !== "";
