import * as Array from "effect/Array";
import * as Option from "effect/Option";
import { modifyFields } from "foldkit/struct";

import type { ClientCommandId } from "@pourover/onboarding/ClientCommandId";

import { redactPassword } from "../../../../domain/Password.ts";
import { AccountBlock } from "./block.ts";
import {
  ChangePassword,
  DeleteAccount,
  FocusPasswordField,
  SendSignInLink,
  SignInAgain,
  SignOutAfterDeletion,
  WaitBeforeSendingLinkAgain,
} from "./command.ts";
import { AccountComposition } from "./composition.ts";
import {
  Deletion,
  Identity,
  type Model,
  PasswordChange,
  PasswordChangeProblem,
  Problem,
  Reauthentication,
  SignInLink,
  canChangePassword,
  canDelete,
  canSendSignInLink,
  canSignInAgain,
} from "./model.ts";
import { OutMessage } from "./outMessage.ts";
import { loadSignedInEmailStep } from "./steps.ts";

const { makeFieldsStep, makeNoopStep, makeOutMessageStep } = AccountBlock;

type LostSessionResult = Readonly<{
  model: Model;
  outMessage?: typeof OutMessage.Type;
}>;

const resendOf = (deletion: Deletion) =>
  Deletion.guards.Unconfirmed(deletion) ? Option.some(deletion.commandId) : Option.none();

const signingOut = (model: Model) => ({
  model: modifyFields(model, { deletion: () => Deletion.SigningOut() }),
  commands: [SignOutAfterDeletion()],
});

const emptyPassword = () => redactPassword("");

const isRound = (deletion: Deletion, commandId: ClientCommandId) =>
  Deletion.guards.Reauthenticating(deletion) && deletion.commandId === commandId;

const reauthenticatingWith =
  (commandId: ClientCommandId, reauthentication: Reauthentication, toLink = (link: SignInLink) => link) =>
  (deletion: Deletion) =>
    Deletion.guards.Reauthenticating(deletion) && deletion.commandId === commandId
      ? Deletion.Reauthenticating({ commandId, reauthentication, link: toLink(deletion.link) })
      : deletion;

const isRetry = Deletion.isAnyOf(["Resending", "DeletingAfterSignIn"]);

export const update = AccountComposition.makeUpdate({
  RequestedLoadSignedInEmail: loadSignedInEmailStep,

  SucceededLoadSignedInEmail: (model, { maybeEmail }): LostSessionResult =>
    Option.match(maybeEmail, {
      onNone: () => ({ model, outMessage: OutMessage.LostSession() }),
      onSome: (email) => ({ model: modifyFields(model, { identity: () => Identity.Loaded({ email }) }) }),
    }),

  FailedLoadSignedInEmail: makeFieldsStep(() => ({ identity: () => Identity.Unavailable() })),

  ClickedRetryLoadSignedInEmail: loadSignedInEmailStep,

  ChangedConfirmation: makeFieldsStep.fromMessage(({ value }) => ({ confirmation: () => value })),

  SubmittedDeletion: (model) => {
    if (!canDelete(model)) {
      return { model };
    }

    const resend = resendOf(model.deletion);
    const deletion = Option.isSome(resend) ? Deletion.Resending() : Deletion.Deleting();

    return {
      model: modifyFields(model, { deletion: () => deletion }),
      commands: [DeleteAccount({ userId: model.userId, resend })],
    };
  },

  SucceededDeleteAccount: signingOut,

  FailedDeleteAccount: (model, { problem, commandId }) =>
    Problem.match(problem, {
      SignedOut: () =>
        Deletion.guards.Resending(model.deletion) ? signingOut(model) : { model, outMessage: OutMessage.LostSession() },
      Forbidden: () => ({ model: modifyFields(model, { deletion: () => Deletion.Refused() }) }),
      ReauthenticationRequired: () => ({
        model: modifyFields(model, {
          password: emptyPassword,
          deletion: () =>
            Deletion.Reauthenticating({
              commandId,
              reauthentication: isRetry(model.deletion) ? Reauthentication.TookTooLong() : Reauthentication.Asked(),
              link: SignInLink.NotSent(),
            }),
        }),
        commands: [FocusPasswordField()],
      }),
      Unavailable: () => ({ model: modifyFields(model, { deletion: () => Deletion.Unconfirmed({ commandId }) }) }),
    }),

  CompletedFocusPasswordField: makeNoopStep(),

  ChangedPassword: makeFieldsStep.fromMessage(({ value }) => ({ password: () => value })),

  SubmittedPassword: (model) => {
    if (
      !Identity.guards.Loaded(model.identity) ||
      !Deletion.guards.Reauthenticating(model.deletion) ||
      !canSignInAgain(model)
    ) {
      return { model };
    }

    const { commandId } = model.deletion;

    return {
      model: modifyFields(model, { deletion: reauthenticatingWith(commandId, Reauthentication.CheckingPassword()) }),
      commands: [SignInAgain({ commandId, email: model.identity.email, password: model.password })],
    };
  },

  SucceededSignInAgain: (model, { commandId }) => {
    if (!isRound(model.deletion, commandId)) {
      return { model };
    }

    return {
      model: modifyFields(model, { password: emptyPassword, deletion: () => Deletion.DeletingAfterSignIn() }),
      commands: [DeleteAccount({ userId: model.userId, resend: Option.some(commandId) })],
    };
  },

  FailedSignInAgain: (model, { commandId, problem }) => {
    if (!isRound(model.deletion, commandId)) {
      return { model };
    }

    return {
      model: modifyFields(model, {
        password: emptyPassword,
        deletion: reauthenticatingWith(commandId, Reauthentication.RefusedPassword({ problem })),
      }),
      commands: [FocusPasswordField()],
    };
  },

  ClickedSendSignInLink: (model) => {
    if (
      !Identity.guards.Loaded(model.identity) ||
      !Deletion.guards.Reauthenticating(model.deletion) ||
      !canSendSignInLink(model)
    ) {
      return { model };
    }

    const { commandId } = model.deletion;

    return {
      model: modifyFields(model, { deletion: reauthenticatingWith(commandId, Reauthentication.SendingLink()) }),
      commands: [SendSignInLink({ commandId, email: model.identity.email })],
    };
  },

  SucceededSendSignInLink: (model, { commandId }) => ({
    model: modifyFields(model, {
      deletion: reauthenticatingWith(commandId, Reauthentication.SentLink(), () => SignInLink.CoolingDown()),
    }),
    commands: Array.filter([WaitBeforeSendingLinkAgain({ commandId })], () => isRound(model.deletion, commandId)),
  }),

  FailedSendSignInLink: makeFieldsStep.fromMessage(({ commandId }) => ({
    deletion: reauthenticatingWith(commandId, Reauthentication.LinkNotSent()),
  })),

  CompletedWaitBeforeSendingLinkAgain: makeFieldsStep.fromMessage(({ commandId }) => ({
    deletion: (deletion) =>
      Deletion.guards.Reauthenticating(deletion) && SignInLink.guards.CoolingDown(deletion.link)
        ? reauthenticatingWith(commandId, deletion.reauthentication, () => SignInLink.Resendable())(deletion)
        : deletion,
  })),

  ClickedCancelReauthentication: (model) =>
    Deletion.guards.Reauthenticating(model.deletion)
      ? {
          model: modifyFields(model, {
            confirmation: () => "",
            password: emptyPassword,
            deletion: () => Deletion.Idle(),
          }),
        }
      : { model },

  SucceededSignOutAfterDeletion: makeOutMessageStep(() => OutMessage.DeletedAccount()),

  FailedSignOutAfterDeletion: makeFieldsStep(() => ({ deletion: () => Deletion.SignOutFailed() })),

  ChangedCurrentPassword: (model, { value }) =>
    PasswordChange.guards.Changing(model.passwordChange)
      ? { model }
      : { model: modifyFields(model, { currentPassword: () => value, passwordChange: () => PasswordChange.Idle() }) },

  ChangedNewPassword: (model, { value }) =>
    PasswordChange.guards.Changing(model.passwordChange)
      ? { model }
      : { model: modifyFields(model, { newPassword: () => value, passwordChange: () => PasswordChange.Idle() }) },

  SubmittedPasswordChange: (model) =>
    canChangePassword(model)
      ? {
          model: modifyFields(model, { passwordChange: () => PasswordChange.Changing() }),
          commands: [ChangePassword({ currentPassword: model.currentPassword, newPassword: model.newPassword })],
        }
      : { model },

  SucceededChangePassword: makeFieldsStep(() => ({
    currentPassword: emptyPassword,
    newPassword: emptyPassword,
    passwordChange: () => PasswordChange.Changed(),
  })),

  FailedChangePassword: (model, { problem }): LostSessionResult =>
    PasswordChangeProblem.guards.SignedOut(problem)
      ? { model, outMessage: OutMessage.LostSession() }
      : {
          model: modifyFields(model, {
            currentPassword: emptyPassword,
            passwordChange: () => PasswordChange.Failed({ problem }),
          }),
        },

  ClickedRetrySignOut: (model) => (Deletion.guards.SignOutFailed(model.deletion) ? signingOut(model) : { model }),
});
