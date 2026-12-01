import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import * as String from "effect/String";
import { defineTaggedUnion } from "foldkit/schema";

import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { UserId } from "@pourover/onboarding/UserId";

import { MINIMUM_PASSWORD_LENGTH, Password, redactPassword } from "../../../../domain/Password.ts";

export const Identity = defineTaggedUnion({
  NotLoaded: {},
  Loading: {},
  Loaded: { email: Schema.String },
  Unavailable: {},
});

export type Identity = typeof Identity.Type;

export const Problem = defineTaggedUnion({
  Forbidden: {},
  ReauthenticationRequired: {},
  SignedOut: {},
  Unavailable: {},
});

export type Problem = typeof Problem.Type;

export const PasswordProblem = defineTaggedUnion({
  Wrong: {},
  Unverified: {},
  Unchecked: {},
});

export type PasswordProblem = typeof PasswordProblem.Type;

export const Reauthentication = defineTaggedUnion({
  Asked: {},
  TookTooLong: {},
  CheckingPassword: {},
  RefusedPassword: { problem: PasswordProblem },
  SendingLink: {},
  SentLink: {},
  LinkNotSent: {},
});

export type Reauthentication = typeof Reauthentication.Type;

export const SignInLink = defineTaggedUnion({
  NotSent: {},
  CoolingDown: {},
  Resendable: {},
});

export type SignInLink = typeof SignInLink.Type;

export const Deletion = defineTaggedUnion({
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

export const PasswordChangeProblem = defineTaggedUnion({
  Wrong: {},
  NoPassword: {},
  Rejected: {},
  TooManyRequests: {},
  SignedOut: {},
  Unavailable: {},
});

export type PasswordChangeProblem = typeof PasswordChangeProblem.Type;

export const PasswordChange = defineTaggedUnion({
  Idle: {},
  Changing: {},
  Changed: {},
  Failed: { problem: PasswordChangeProblem },
});

export type PasswordChange = typeof PasswordChange.Type;

// Foldkit's dev model preservation sends `Schema.toCodecJson(Model)` to the Vite server.
const UnpreservedPassword = Schema.Literal("").pipe(
  Schema.decodeTo(Password, {
    decode: SchemaGetter.transform(() => redactPassword("")),
    encode: SchemaGetter.transform(() => "" as const),
  }),
);

export const Model = Schema.Struct({
  userId: UserId,
  identity: Identity,
  confirmation: Schema.String,
  password: UnpreservedPassword,
  deletion: Deletion,
  currentPassword: UnpreservedPassword,
  newPassword: UnpreservedPassword,
  passwordChange: PasswordChange,
});

export type Model = typeof Model.Type;

const isOpen = Deletion.isAnyOf(["Idle", "LinkExpired", "Refused", "Unconfirmed"]);

const isConfirmed = (model: Model): boolean =>
  Identity.guards.Loaded(model.identity) &&
  String.toLowerCase(String.trim(model.confirmation)) === String.toLowerCase(model.identity.email);

export const canDelete = (model: Model): boolean => isOpen(model.deletion) && isConfirmed(model);

const isAwaitingReauthentication = Reauthentication.isAnyOf(["CheckingPassword", "SendingLink"]);

const isAskingToConfirm = (deletion: Deletion): boolean =>
  Deletion.guards.Reauthenticating(deletion) && !isAwaitingReauthentication(deletion.reauthentication);

export const canSendSignInLink = (model: Model): boolean =>
  isAskingToConfirm(model.deletion) &&
  Deletion.guards.Reauthenticating(model.deletion) &&
  !SignInLink.guards.CoolingDown(model.deletion.link);

export const canChangePassword = (model: Model): boolean =>
  !PasswordChange.guards.Changing(model.passwordChange) &&
  Redacted.value(model.currentPassword) !== "" &&
  Redacted.value(model.newPassword).length >= MINIMUM_PASSWORD_LENGTH;

export const canSignInAgain = (model: Model): boolean =>
  isAskingToConfirm(model.deletion) && Redacted.value(model.password) !== "";
