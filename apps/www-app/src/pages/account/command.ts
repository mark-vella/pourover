import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Command from "effect/ui/Command";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";

import { ClientCommandId, makeClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { UserId } from "@pourover/onboarding/UserId";

import { Password } from "../../domain/Password.ts";
import { ApplicationRoute } from "../../routes.ts";
import { AuthSession } from "../../service/AuthSession.ts";
import { Onboarding } from "../../service/Onboarding.ts";
import { AccountPageMessage } from "./message.ts";
import * as Model from "./model.ts";

/** DOM element id of the password reauthentication input. */
export const PASSWORD_FIELD_ID = "reauthentication-password";

const LINK_RESEND_WAIT = Duration.seconds(30);

const accountCallback = () => ApplicationRoute.Account.href();

const failedDeletion = (problem: Model.Problem, commandId: ClientCommandId) =>
  Effect.succeed(AccountPageMessage.FailedDeleteAccount({ problem, commandId }));

const failedSignInAgain = (problem: Model.PasswordProblem, commandId: ClientCommandId) =>
  Effect.succeed(AccountPageMessage.FailedSignInAgain({ commandId, problem }));

const failedPasswordChange = (problem: Model.PasswordChangeProblem) =>
  Effect.succeed(AccountPageMessage.FailedChangePassword({ problem }));

/** Command that reads the signed-in client's email address from the session without refreshing it. */
export class LoadSignedInEmail extends Command.Service<LoadSignedInEmail>()(
  "@pourover/www-app/pages/account/command/LoadSignedInEmail",
  { success: AccountPageMessage },
) {
  /** Layer that wires `LoadSignedInEmail` to `AuthSession`. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const authSession = yield* AuthSession;

      return () =>
        authSession.signedInEmail.pipe(
          Effect.map((maybeEmail) => AccountPageMessage.SucceededLoadSignedInEmail({ maybeEmail })),
          Effect.catchTag("AuthenticationUnavailable", () =>
            Effect.succeed(AccountPageMessage.FailedLoadSignedInEmail()),
          ),
        );
    }),
  );
}

/** Command that submits or resends client account deletion under a client-owned command id. */
export class DeleteAccount extends Command.Service<DeleteAccount>()(
  "@pourover/www-app/pages/account/command/DeleteAccount",
  {
    args: { userId: UserId, resend: Schema.Option(ClientCommandId) },
    success: AccountPageMessage,
  },
) {
  /** Layer that wires `DeleteAccount` to `Onboarding`. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const onboarding = yield* Onboarding;

      return (args) =>
        Effect.gen(function* () {
          const commandId = yield* Option.match(args.resend, {
            onNone: () => makeClientCommandId(args.userId),
            onSome: Effect.succeed,
          });

          return yield* onboarding.deleteAccount({ userId: args.userId, commandId }).pipe(
            Effect.as(AccountPageMessage.SucceededDeleteAccount()),
            Effect.catchTags({
              OnboardingForbidden: () => failedDeletion(Model.Problem.Forbidden(), commandId),
              ReauthenticationRequired: () => failedDeletion(Model.Problem.ReauthenticationRequired(), commandId),
              Unauthorized: () => failedDeletion(Model.Problem.SignedOut(), commandId),
              AuthenticationUnavailable: () => failedDeletion(Model.Problem.Unavailable(), commandId),
              OnboardingUnavailable: () => failedDeletion(Model.Problem.Unavailable(), commandId),
            }),
          );
        });
    }),
  );
}

/** Element ref for focusing the password reauthentication input. */
export const PasswordField = Html.ref("AccountPassword", "input");

/** Creates a no-op focus command targeting the reauthentication password input. */
export const focusPasswordField = () => HtmlCommand.Focus.make({ ref: PasswordField }).pipe(Command.asNoop);

/** Command that reauthenticates the client with their password before retrying account deletion. */
export class SignInAgain extends Command.Service<SignInAgain>()("@pourover/www-app/pages/account/command/SignInAgain", {
  args: { commandId: ClientCommandId, email: Schema.String, password: Password },
  success: AccountPageMessage,
}) {
  /** Layer that wires `SignInAgain` to `AuthSession`. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const authSession = yield* AuthSession;

      return (args) =>
        authSession
          .signIn({ credentials: { email: args.email, password: args.password }, callbackURL: accountCallback() })
          .pipe(
            Effect.as(AccountPageMessage.SucceededSignInAgain({ commandId: args.commandId })),
            Effect.catchTags({
              InvalidCredentials: () => failedSignInAgain(Model.PasswordProblem.Wrong(), args.commandId),
              EmailNotVerified: () => failedSignInAgain(Model.PasswordProblem.Unverified(), args.commandId),
              AuthenticationUnavailable: () => failedSignInAgain(Model.PasswordProblem.Unchecked(), args.commandId),
            }),
          );
    }),
  );
}

/** Command that emails a fresh sign-in link to reauthenticate before deleting the account. */
export class SendSignInLink extends Command.Service<SendSignInLink>()(
  "@pourover/www-app/pages/account/command/SendSignInLink",
  {
    args: { commandId: ClientCommandId, email: Schema.String },
    success: AccountPageMessage,
  },
) {
  /** Layer that wires `SendSignInLink` to `AuthSession`. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const authSession = yield* AuthSession;

      return (args) =>
        authSession.sendMagicLink({ email: args.email, callbackURL: accountCallback() }).pipe(
          Effect.as(AccountPageMessage.SucceededSendSignInLink({ commandId: args.commandId })),
          Effect.catchTag("AuthenticationUnavailable", () =>
            Effect.succeed(AccountPageMessage.FailedSendSignInLink({ commandId: args.commandId })),
          ),
        );
    }),
  );
}

/** Command that waits for the 30-second cooldown before re-enabling the sign-in link resend button. */
export class WaitBeforeSendingLinkAgain extends Command.Service<WaitBeforeSendingLinkAgain>()(
  "@pourover/www-app/pages/account/command/WaitBeforeSendingLinkAgain",
  {
    args: { commandId: ClientCommandId },
    success: AccountPageMessage,
  },
) {
  /** Layer that sleeps for `LINK_RESEND_WAIT` before emitting completion. */
  static readonly layer = this.toLayer((args) =>
    Effect.sleep(LINK_RESEND_WAIT).pipe(
      Effect.as(AccountPageMessage.CompletedWaitBeforeSendingLinkAgain({ commandId: args.commandId })),
    ),
  );
}

// AuthSession has logged the cause of every AuthenticationUnavailable before it reaches this handler.
/** Command that changes the client's password and signs out every other device. */
export class ChangePassword extends Command.Service<ChangePassword>()(
  "@pourover/www-app/pages/account/command/ChangePassword",
  {
    args: { currentPassword: Password, newPassword: Password },
    success: AccountPageMessage,
  },
) {
  /** Layer that wires `ChangePassword` to `AuthSession`. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const authSession = yield* AuthSession;

      return (args) =>
        authSession.changePassword({ currentPassword: args.currentPassword, newPassword: args.newPassword }).pipe(
          Effect.as(AccountPageMessage.SucceededChangePassword()),
          Effect.catchTags({
            WrongPassword: () => failedPasswordChange(Model.PasswordChangeProblem.Wrong()),
            NoPassword: () => failedPasswordChange(Model.PasswordChangeProblem.NoPassword()),
            PasswordRejected: () => failedPasswordChange(Model.PasswordChangeProblem.Rejected()),
            TooManyRequests: () => failedPasswordChange(Model.PasswordChangeProblem.TooManyRequests()),
            SessionEnded: () => failedPasswordChange(Model.PasswordChangeProblem.SignedOut()),
            AuthenticationUnavailable: () => failedPasswordChange(Model.PasswordChangeProblem.Unavailable()),
          }),
        );
    }),
  );
}

/** Command that clears the local browser session after account deletion succeeds. */
export class SignOutAfterDeletion extends Command.Service<SignOutAfterDeletion>()(
  "@pourover/www-app/pages/account/command/SignOutAfterDeletion",
  { success: AccountPageMessage },
) {
  /** Layer that wires `SignOutAfterDeletion` to `AuthSession`. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const authSession = yield* AuthSession;

      return () =>
        authSession.signOut.pipe(
          Effect.as(AccountPageMessage.SucceededSignOutAfterDeletion()),
          Effect.catchTag("AuthenticationUnavailable", () =>
            Effect.succeed(AccountPageMessage.FailedSignOutAfterDeletion()),
          ),
        );
    }),
  );
}
