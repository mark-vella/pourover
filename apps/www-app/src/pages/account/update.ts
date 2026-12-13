import * as Function from "effect/Function";
import * as Option from "effect/Option";
import type * as Component from "effect/ui/Component";
import * as UiStruct from "effect/ui/UiStruct";

import type { ClientCommandId } from "@pourover/onboarding/ClientCommandId";

import { redactPassword } from "../../domain/Password.ts";
import { linkExpired } from "../../routes.ts";
import * as AccountCommand from "./command.ts";
import { AccountPageEvents, AccountPageMessage } from "./message.ts";
import * as Model from "./model.ts";

type Update = Component.Update<Model.AccountPageModel, AccountPageMessage, AccountPageEvents, {}>;

const loadSignedInEmail = ($: Update, model: Model.AccountPageModel) =>
  Option.match(Model.startLoading(model), {
    onNone: () => $.set(model),
    onSome: (loading) => $.set(loading).run(AccountCommand.LoadSignedInEmail.make()),
  });

const resendOf = (deletion: Model.Deletion) =>
  Model.Deletion.guards.Unconfirmed(deletion) ? Option.some(deletion.commandId) : Option.none();

const signingOut = ($: Update) =>
  $.evolve({ deletion: Model.Deletion.SigningOut() }).run(AccountCommand.SignOutAfterDeletion.make());

const emptyPassword = () => redactPassword("");

const isRound = (deletion: Model.Deletion, commandId: ClientCommandId) =>
  Model.Deletion.guards.Reauthenticating(deletion) && deletion.commandId === commandId;

const reauthenticatingWith =
  (commandId: ClientCommandId, reauthentication: Model.Reauthentication, toLink = (link: Model.SignInLink) => link) =>
  (deletion: Model.Deletion) =>
    Model.Deletion.guards.Reauthenticating(deletion) && deletion.commandId === commandId
      ? Model.Deletion.Reauthenticating({ commandId, reauthentication, link: toLink(deletion.link) })
      : deletion;

const isRetry = Model.Deletion.isAnyOf(["Resending", "DeletingAfterSignIn"]);

// An expired link's notice shows on a delete form with nothing in flight and nothing to resend.
const withLinkNotice = (deletion: Model.Deletion): Model.Deletion =>
  Model.Deletion.guards.Idle(deletion) ? Model.Deletion.LinkExpired() : deletion;

/** Applies an account page message to produce the next model and any commands or parent events. */
export const update = ($: Update, message: AccountPageMessage) =>
  AccountPageMessage.match(message, {
    ChangedRoute: (changed) => {
      const heard = UiStruct.evolve($.model, {
        route: changed.route,
        deletion: (deletion) => (linkExpired(changed.route) ? withLinkNotice(deletion) : deletion),
      });

      return Model.showsAccount(changed.route) ? loadSignedInEmail($, heard) : heard;
    },

    SucceededLoadSignedInEmail: (loaded) =>
      Option.match(loaded.maybeEmail, {
        onNone: () => $.emit(AccountPageEvents.LostSession()),
        onSome: (email) => $.evolve({ identity: Model.Identity.Loaded({ email }) }),
      }),

    FailedLoadSignedInEmail: () => $.evolve({ identity: Model.Identity.Unavailable() }),

    ClickedRetryLoadSignedInEmail: () => loadSignedInEmail($, $.model),

    ChangedConfirmation: (changed) => $.evolve({ confirmation: changed.value }),

    SubmittedDeletion: () => {
      const { model } = $;

      if (!Model.canDelete(model)) {
        return model;
      }

      const maybeResend = resendOf(model.deletion);
      const deletion = Option.isSome(maybeResend) ? Model.Deletion.Resending() : Model.Deletion.Deleting();

      return $.evolve({ deletion }).run(
        AccountCommand.DeleteAccount.make({ userId: model.userId, resend: maybeResend }),
      );
    },

    SucceededDeleteAccount: () => signingOut($),

    FailedDeleteAccount: (failed) =>
      Model.Problem.match(failed.problem, {
        SignedOut: () =>
          Model.Deletion.guards.Resending($.model.deletion) ? signingOut($) : $.emit(AccountPageEvents.LostSession()),
        Forbidden: () => $.evolve({ deletion: Model.Deletion.Refused() }),
        ReauthenticationRequired: () =>
          $.evolve({
            password: emptyPassword(),
            deletion: Model.Deletion.Reauthenticating({
              commandId: failed.commandId,
              reauthentication: isRetry($.model.deletion)
                ? Model.Reauthentication.TookTooLong()
                : Model.Reauthentication.Asked(),
              link: Model.SignInLink.NotSent(),
            }),
          }).run(AccountCommand.focusPasswordField()),
        Unavailable: () => $.evolve({ deletion: Model.Deletion.Unconfirmed({ commandId: failed.commandId }) }),
      }),

    ChangedPassword: (changed) => $.evolve({ password: changed.value }),

    SubmittedPassword: () => {
      const { model } = $;

      if (
        !Model.Identity.guards.Loaded(model.identity) ||
        !Model.Deletion.guards.Reauthenticating(model.deletion) ||
        !Model.canSignInAgain(model)
      ) {
        return model;
      }

      const { commandId } = model.deletion;

      return $.evolve({ deletion: reauthenticatingWith(commandId, Model.Reauthentication.CheckingPassword()) }).run(
        AccountCommand.SignInAgain.make({ commandId, email: model.identity.email, password: model.password }),
      );
    },

    SucceededSignInAgain: (succeeded) => {
      if (!isRound($.model.deletion, succeeded.commandId)) {
        return $.model;
      }

      return $.evolve({ password: emptyPassword(), deletion: Model.Deletion.DeletingAfterSignIn() }).run(
        AccountCommand.DeleteAccount.make({ userId: $.model.userId, resend: Option.some(succeeded.commandId) }),
      );
    },

    FailedSignInAgain: (failed) => {
      if (!isRound($.model.deletion, failed.commandId)) {
        return $.model;
      }

      return $.evolve({
        password: emptyPassword(),
        deletion: reauthenticatingWith(
          failed.commandId,
          Model.Reauthentication.RefusedPassword({ problem: failed.problem }),
        ),
      }).run(AccountCommand.focusPasswordField());
    },

    ClickedSendSignInLink: () => {
      const { model } = $;

      if (
        !Model.Identity.guards.Loaded(model.identity) ||
        !Model.Deletion.guards.Reauthenticating(model.deletion) ||
        !Model.canSendSignInLink(model)
      ) {
        return model;
      }

      const { commandId } = model.deletion;

      return $.evolve({ deletion: reauthenticatingWith(commandId, Model.Reauthentication.SendingLink()) }).run(
        AccountCommand.SendSignInLink.make({ commandId, email: model.identity.email }),
      );
    },

    SucceededSendSignInLink: (succeeded) => {
      const sent = $.evolve({
        deletion: reauthenticatingWith(succeeded.commandId, Model.Reauthentication.SentLink(), () =>
          Model.SignInLink.CoolingDown(),
        ),
      });

      return isRound($.model.deletion, succeeded.commandId)
        ? sent.run(AccountCommand.WaitBeforeSendingLinkAgain.make({ commandId: succeeded.commandId }))
        : sent;
    },

    FailedSendSignInLink: (failed) =>
      $.evolve({ deletion: reauthenticatingWith(failed.commandId, Model.Reauthentication.LinkNotSent()) }),

    CompletedWaitBeforeSendingLinkAgain: (completed) =>
      $.evolve({
        deletion: (deletion) =>
          Model.Deletion.guards.Reauthenticating(deletion) && Model.SignInLink.guards.CoolingDown(deletion.link)
            ? Function.pipe(
                deletion,
                reauthenticatingWith(completed.commandId, deletion.reauthentication, () =>
                  Model.SignInLink.Resendable(),
                ),
              )
            : deletion,
      }),

    ClickedCancelReauthentication: () =>
      Model.Deletion.guards.Reauthenticating($.model.deletion)
        ? $.evolve({ confirmation: "", password: emptyPassword(), deletion: Model.Deletion.Idle() })
        : $.model,

    SucceededSignOutAfterDeletion: () => $.emit(AccountPageEvents.DeletedAccount()),

    FailedSignOutAfterDeletion: () => $.evolve({ deletion: Model.Deletion.SignOutFailed() }),

    ChangedCurrentPassword: (changed) =>
      Model.PasswordChange.guards.Changing($.model.passwordChange)
        ? $.model
        : $.evolve({ currentPassword: changed.value, passwordChange: Model.PasswordChange.Idle() }),

    ChangedNewPassword: (changed) =>
      Model.PasswordChange.guards.Changing($.model.passwordChange)
        ? $.model
        : $.evolve({ newPassword: changed.value, passwordChange: Model.PasswordChange.Idle() }),

    SubmittedPasswordChange: () =>
      Model.canChangePassword($.model)
        ? $.evolve({ passwordChange: Model.PasswordChange.Changing() }).run(
            AccountCommand.ChangePassword.make({
              currentPassword: $.model.currentPassword,
              newPassword: $.model.newPassword,
            }),
          )
        : $.model,

    SucceededChangePassword: () =>
      $.evolve({
        currentPassword: emptyPassword(),
        newPassword: emptyPassword(),
        passwordChange: Model.PasswordChange.Changed(),
      }),

    FailedChangePassword: (failed) =>
      Model.PasswordChangeProblem.guards.SignedOut(failed.problem)
        ? $.emit(AccountPageEvents.LostSession())
        : $.evolve({
            currentPassword: emptyPassword(),
            passwordChange: Model.PasswordChange.Failed({ problem: failed.problem }),
          }),

    ClickedRetrySignOut: () => (Model.Deletion.guards.SignOutFailed($.model.deletion) ? signingOut($) : $.model),
  });
