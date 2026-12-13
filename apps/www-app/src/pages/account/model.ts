import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as UiSchema from "@effect/ui/UiSchema";
import * as UiStruct from "@effect/ui/UiStruct";

import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { UserId } from "@pourover/onboarding/UserId";

import { MINIMUM_PASSWORD_LENGTH, Password, redactPassword } from "../../domain/Password.ts";
import { ApplicationRoute, LoggedInRoute, linkExpired } from "../../routes.ts";

export const Identity = UiSchema.TaggedEnum({
  NotLoaded: {},
  Loading: {},
  Loaded: { email: Schema.String },
  Unavailable: {},
});

export type Identity = typeof Identity.Type;

export const Problem = UiSchema.TaggedEnum({
  Forbidden: {},
  ReauthenticationRequired: {},
  SignedOut: {},
  Unavailable: {},
});

export type Problem = typeof Problem.Type;

export const PasswordProblem = UiSchema.TaggedEnum({
  Wrong: {},
  Unverified: {},
  Unchecked: {},
});

export type PasswordProblem = typeof PasswordProblem.Type;

export const Reauthentication = UiSchema.TaggedEnum({
  Asked: {},
  TookTooLong: {},
  CheckingPassword: {},
  RefusedPassword: { problem: PasswordProblem },
  SendingLink: {},
  SentLink: {},
  LinkNotSent: {},
});

export type Reauthentication = typeof Reauthentication.Type;

export const SignInLink = UiSchema.TaggedEnum({
  NotSent: {},
  CoolingDown: {},
  Resendable: {},
});

export type SignInLink = typeof SignInLink.Type;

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

export type Deletion = typeof Deletion.Type;

export const PasswordChangeProblem = UiSchema.TaggedEnum({
  Wrong: {},
  NoPassword: {},
  Rejected: {},
  TooManyRequests: {},
  SignedOut: {},
  Unavailable: {},
});

export type PasswordChangeProblem = typeof PasswordChangeProblem.Type;

export const PasswordChange = UiSchema.TaggedEnum({
  Idle: {},
  Changing: {},
  Changed: {},
  Failed: { problem: PasswordChangeProblem },
});

export type PasswordChange = typeof PasswordChange.Type;

/** The page's state. The three passwords are `Schema.Redacted`, so no history entry, hydration or DevTools record holds them. */
export const AccountPageModel = Schema.Struct({
  userId: UserId,
  route: LoggedInRoute,
  identity: Identity,
  confirmation: Schema.String,
  password: Password,
  deletion: Deletion,
  currentPassword: Password,
  newPassword: Password,
  passwordChange: PasswordChange,
});

export type AccountPageModel = typeof AccountPageModel.Type;

export const initModel = (userId: UserId, route: LoggedInRoute): AccountPageModel => ({
  userId,
  route,
  identity: Identity.NotLoaded(),
  confirmation: "",
  password: redactPassword(""),
  deletion: linkExpired(route) ? Deletion.LinkExpired() : Deletion.Idle(),
  currentPassword: redactPassword(""),
  newPassword: redactPassword(""),
  passwordChange: PasswordChange.Idle(),
});

/** Whether the page shows at `route`: only there does it read who is signed in. */
export const showsAccount = ApplicationRoute.guards.Account;

const isLoadable = Identity.isAnyOf(["NotLoaded", "Unavailable"]);

/** The page reading who is signed in, unless a read is running or has answered. */
export const startLoading = (model: AccountPageModel): Option.Option<AccountPageModel> =>
  isLoadable(model.identity) ? Option.some(UiStruct.evolve(model, { identity: Identity.Loading() })) : Option.none();

const isOpen = Deletion.isAnyOf(["Idle", "LinkExpired", "Refused", "Unconfirmed"]);

const isConfirmed = (model: AccountPageModel): boolean =>
  Identity.guards.Loaded(model.identity) &&
  String.toLowerCase(String.trim(model.confirmation)) === String.toLowerCase(model.identity.email);

export const canDelete = (model: AccountPageModel): boolean => isOpen(model.deletion) && isConfirmed(model);

const isAwaitingReauthentication = Reauthentication.isAnyOf(["CheckingPassword", "SendingLink"]);

const isAskingToConfirm = (deletion: Deletion): boolean =>
  Deletion.guards.Reauthenticating(deletion) && !isAwaitingReauthentication(deletion.reauthentication);

export const canSendSignInLink = (model: AccountPageModel): boolean =>
  isAskingToConfirm(model.deletion) &&
  Deletion.guards.Reauthenticating(model.deletion) &&
  !SignInLink.guards.CoolingDown(model.deletion.link);

export const canChangePassword = (model: AccountPageModel): boolean =>
  !PasswordChange.guards.Changing(model.passwordChange) &&
  Redacted.value(model.currentPassword) !== "" &&
  Redacted.value(model.newPassword).length >= MINIMUM_PASSWORD_LENGTH;

export const canSignInAgain = (model: AccountPageModel): boolean =>
  isAskingToConfirm(model.deletion) && Redacted.value(model.password) !== "";
