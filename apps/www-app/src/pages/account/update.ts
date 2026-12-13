import * as Option from "effect/Option";

import type * as Component from "@effect/ui/Component";
import * as UiStruct from "@effect/ui/UiStruct";

import type { ClientCommandId } from "@pourover/onboarding/ClientCommandId";

import { redactPassword } from "../../domain/Password.ts";
import { linkExpired } from "../../routes.ts";
import {
  ChangePassword,
  DeleteAccount,
  LoadSignedInEmail,
  SendSignInLink,
  SignInAgain,
  SignOutAfterDeletion,
  WaitBeforeSendingLinkAgain,
  focusPasswordField,
} from "./command.ts";
import { AccountPageEvents, AccountPageMessage } from "./message.ts";
import {
  type AccountPageModel,
  Deletion,
  Identity,
  PasswordChange,
  PasswordChangeProblem,
  Problem,
  Reauthentication,
  SignInLink,
  canChangePassword,
  canDelete,
  canSendSignInLink,
  canSignInAgain,
  showsAccount,
  startLoading,
} from "./model.ts";

type Update = Component.Update<AccountPageModel, AccountPageMessage, AccountPageEvents, {}>;

const loadSignedInEmail = ($: Update, model: AccountPageModel) =>
  Option.match(startLoading(model), {
    onNone: () => $.set(model),
    onSome: (loading) => $.set(loading).run(LoadSignedInEmail.make()),
  });

const resendOf = (deletion: Deletion) =>
  Deletion.guards.Unconfirmed(deletion) ? Option.some(deletion.commandId) : Option.none();

const signingOut = ($: Update) => $.evolve({ deletion: Deletion.SigningOut() }).run(SignOutAfterDeletion.make());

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

/** An expired link's notice shows on a delete form with nothing in flight and nothing to resend. */
const withLinkNotice = (deletion: Deletion): Deletion =>
  Deletion.guards.Idle(deletion) ? Deletion.LinkExpired() : deletion;

export const update = ($: Update, message: AccountPageMessage) =>
  AccountPageMessage.match(message, {
    ChangedRoute: ({ route }) => {
      const heard = UiStruct.evolve($.model, {
        route,
        deletion: (deletion) => (linkExpired(route) ? withLinkNotice(deletion) : deletion),
      });

      return showsAccount(route) ? loadSignedInEmail($, heard) : heard;
    },

    SucceededLoadSignedInEmail: ({ maybeEmail }) =>
      Option.match(maybeEmail, {
        onNone: () => $.emit(AccountPageEvents.LostSession()),
        onSome: (email) => $.evolve({ identity: Identity.Loaded({ email }) }),
      }),

    FailedLoadSignedInEmail: () => $.evolve({ identity: Identity.Unavailable() }),

    ClickedRetryLoadSignedInEmail: () => loadSignedInEmail($, $.model),

    ChangedConfirmation: ({ value }) => $.evolve({ confirmation: value }),

    SubmittedDeletion: () => {
      const { model } = $;

      if (!canDelete(model)) {
        return model;
      }

      const resend = resendOf(model.deletion);
      const deletion = Option.isSome(resend) ? Deletion.Resending() : Deletion.Deleting();

      return $.evolve({ deletion }).run(DeleteAccount.make({ userId: model.userId, resend }));
    },

    SucceededDeleteAccount: () => signingOut($),

    FailedDeleteAccount: ({ problem, commandId }) =>
      Problem.match(problem, {
        SignedOut: () =>
          Deletion.guards.Resending($.model.deletion) ? signingOut($) : $.emit(AccountPageEvents.LostSession()),
        Forbidden: () => $.evolve({ deletion: Deletion.Refused() }),
        ReauthenticationRequired: () =>
          $.evolve({
            password: emptyPassword(),
            deletion: Deletion.Reauthenticating({
              commandId,
              reauthentication: isRetry($.model.deletion) ? Reauthentication.TookTooLong() : Reauthentication.Asked(),
              link: SignInLink.NotSent(),
            }),
          }).run(focusPasswordField()),
        Unavailable: () => $.evolve({ deletion: Deletion.Unconfirmed({ commandId }) }),
      }),

    ChangedPassword: ({ value }) => $.evolve({ password: value }),

    SubmittedPassword: () => {
      const { model } = $;

      if (
        !Identity.guards.Loaded(model.identity) ||
        !Deletion.guards.Reauthenticating(model.deletion) ||
        !canSignInAgain(model)
      ) {
        return model;
      }

      const { commandId } = model.deletion;

      return $.evolve({ deletion: reauthenticatingWith(commandId, Reauthentication.CheckingPassword()) }).run(
        SignInAgain.make({ commandId, email: model.identity.email, password: model.password }),
      );
    },

    SucceededSignInAgain: ({ commandId }) => {
      if (!isRound($.model.deletion, commandId)) {
        return $.model;
      }

      return $.evolve({ password: emptyPassword(), deletion: Deletion.DeletingAfterSignIn() }).run(
        DeleteAccount.make({ userId: $.model.userId, resend: Option.some(commandId) }),
      );
    },

    FailedSignInAgain: ({ commandId, problem }) => {
      if (!isRound($.model.deletion, commandId)) {
        return $.model;
      }

      return $.evolve({
        password: emptyPassword(),
        deletion: reauthenticatingWith(commandId, Reauthentication.RefusedPassword({ problem })),
      }).run(focusPasswordField());
    },

    ClickedSendSignInLink: () => {
      const { model } = $;

      if (
        !Identity.guards.Loaded(model.identity) ||
        !Deletion.guards.Reauthenticating(model.deletion) ||
        !canSendSignInLink(model)
      ) {
        return model;
      }

      const { commandId } = model.deletion;

      return $.evolve({ deletion: reauthenticatingWith(commandId, Reauthentication.SendingLink()) }).run(
        SendSignInLink.make({ commandId, email: model.identity.email }),
      );
    },

    SucceededSendSignInLink: ({ commandId }) => {
      const sent = $.evolve({
        deletion: reauthenticatingWith(commandId, Reauthentication.SentLink(), () => SignInLink.CoolingDown()),
      });

      return isRound($.model.deletion, commandId) ? sent.run(WaitBeforeSendingLinkAgain.make({ commandId })) : sent;
    },

    FailedSendSignInLink: ({ commandId }) =>
      $.evolve({ deletion: reauthenticatingWith(commandId, Reauthentication.LinkNotSent()) }),

    CompletedWaitBeforeSendingLinkAgain: ({ commandId }) =>
      $.evolve({
        deletion: (deletion) =>
          Deletion.guards.Reauthenticating(deletion) && SignInLink.guards.CoolingDown(deletion.link)
            ? reauthenticatingWith(commandId, deletion.reauthentication, () => SignInLink.Resendable())(deletion)
            : deletion,
      }),

    ClickedCancelReauthentication: () =>
      Deletion.guards.Reauthenticating($.model.deletion)
        ? $.evolve({ confirmation: "", password: emptyPassword(), deletion: Deletion.Idle() })
        : $.model,

    SucceededSignOutAfterDeletion: () => $.emit(AccountPageEvents.DeletedAccount()),

    FailedSignOutAfterDeletion: () => $.evolve({ deletion: Deletion.SignOutFailed() }),

    ChangedCurrentPassword: ({ value }) =>
      PasswordChange.guards.Changing($.model.passwordChange)
        ? $.model
        : $.evolve({ currentPassword: value, passwordChange: PasswordChange.Idle() }),

    ChangedNewPassword: ({ value }) =>
      PasswordChange.guards.Changing($.model.passwordChange)
        ? $.model
        : $.evolve({ newPassword: value, passwordChange: PasswordChange.Idle() }),

    SubmittedPasswordChange: () =>
      canChangePassword($.model)
        ? $.evolve({ passwordChange: PasswordChange.Changing() }).run(
            ChangePassword.make({ currentPassword: $.model.currentPassword, newPassword: $.model.newPassword }),
          )
        : $.model,

    SucceededChangePassword: () =>
      $.evolve({
        currentPassword: emptyPassword(),
        newPassword: emptyPassword(),
        passwordChange: PasswordChange.Changed(),
      }),

    FailedChangePassword: ({ problem }) =>
      PasswordChangeProblem.guards.SignedOut(problem)
        ? $.emit(AccountPageEvents.LostSession())
        : $.evolve({ currentPassword: emptyPassword(), passwordChange: PasswordChange.Failed({ problem }) }),

    ClickedRetrySignOut: () => (Deletion.guards.SignOutFailed($.model.deletion) ? signingOut($) : $.model),
  });
