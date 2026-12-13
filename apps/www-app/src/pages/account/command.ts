import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as Command from "@effect/ui/Command";
import * as Html from "@effect/ui/html/Html";
import * as HtmlCommand from "@effect/ui/html/HtmlCommand";

import { ClientCommandId, makeClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { UserId } from "@pourover/onboarding/UserId";

import { Password } from "../../domain/Password.ts";
import { ApplicationRoute } from "../../routes.ts";
import { AuthSession } from "../../service/AuthSession.ts";
import { Onboarding } from "../../service/Onboarding.ts";
import { AccountPageMessage } from "./message.ts";
import { PasswordChangeProblem, PasswordProblem, Problem } from "./model.ts";

export const PASSWORD_FIELD_ID = "reauthentication-password";

const LINK_RESEND_WAIT = Duration.seconds(30);

/** Where a sign-in again, by password or by link, lands: this page. */
const accountCallback = () => ApplicationRoute.Account.href();

const failedDeletion = (problem: Problem, commandId: ClientCommandId) =>
  Effect.succeed(AccountPageMessage.FailedDeleteAccount({ problem, commandId }));

const failedSignInAgain = (problem: PasswordProblem, commandId: ClientCommandId) =>
  Effect.succeed(AccountPageMessage.FailedSignInAgain({ commandId, problem }));

const failedPasswordChange = (problem: PasswordChangeProblem) =>
  Effect.succeed(AccountPageMessage.FailedChangePassword({ problem }));

export class LoadSignedInEmail extends Command.Service<LoadSignedInEmail>()(
  "@pourover/www-app/pages/account/command/LoadSignedInEmail",
  { success: AccountPageMessage },
) {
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

export class DeleteAccount extends Command.Service<DeleteAccount>()(
  "@pourover/www-app/pages/account/command/DeleteAccount",
  {
    args: { userId: UserId, resend: Schema.Option(ClientCommandId) },
    success: AccountPageMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const onboarding = yield* Onboarding;

      return ({ userId, resend }) =>
        Effect.gen(function* () {
          const commandId = yield* Option.match(resend, {
            onNone: () => makeClientCommandId(userId),
            onSome: Effect.succeed,
          });

          return yield* onboarding.deleteAccount({ userId, commandId }).pipe(
            Effect.as(AccountPageMessage.SucceededDeleteAccount()),
            Effect.catchTags({
              OnboardingForbidden: () => failedDeletion(Problem.Forbidden(), commandId),
              ReauthenticationRequired: () => failedDeletion(Problem.ReauthenticationRequired(), commandId),
              Unauthorized: () => failedDeletion(Problem.SignedOut(), commandId),
              AuthenticationUnavailable: () => failedDeletion(Problem.Unavailable(), commandId),
              OnboardingUnavailable: () => failedDeletion(Problem.Unavailable(), commandId),
            }),
          );
        });
    }),
  );
}

export const PasswordField = Html.ref("AccountPassword", "input");

export const focusPasswordField = () => HtmlCommand.Focus.make({ ref: PasswordField }).pipe(Command.asNoop);

export class SignInAgain extends Command.Service<SignInAgain>()("@pourover/www-app/pages/account/command/SignInAgain", {
  args: { commandId: ClientCommandId, email: Schema.String, password: Password },
  success: AccountPageMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const authSession = yield* AuthSession;

      return ({ commandId, email, password }) =>
        authSession.signIn({ credentials: { email, password }, callbackURL: accountCallback() }).pipe(
          Effect.as(AccountPageMessage.SucceededSignInAgain({ commandId })),
          Effect.catchTags({
            InvalidCredentials: () => failedSignInAgain(PasswordProblem.Wrong(), commandId),
            EmailNotVerified: () => failedSignInAgain(PasswordProblem.Unverified(), commandId),
            AuthenticationUnavailable: () => failedSignInAgain(PasswordProblem.Unchecked(), commandId),
          }),
        );
    }),
  );
}

export class SendSignInLink extends Command.Service<SendSignInLink>()(
  "@pourover/www-app/pages/account/command/SendSignInLink",
  {
    args: { commandId: ClientCommandId, email: Schema.String },
    success: AccountPageMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const authSession = yield* AuthSession;

      return ({ commandId, email }) =>
        authSession.sendMagicLink({ email, callbackURL: accountCallback() }).pipe(
          Effect.as(AccountPageMessage.SucceededSendSignInLink({ commandId })),
          Effect.catchTag("AuthenticationUnavailable", () =>
            Effect.succeed(AccountPageMessage.FailedSendSignInLink({ commandId })),
          ),
        );
    }),
  );
}

export class WaitBeforeSendingLinkAgain extends Command.Service<WaitBeforeSendingLinkAgain>()(
  "@pourover/www-app/pages/account/command/WaitBeforeSendingLinkAgain",
  {
    args: { commandId: ClientCommandId },
    success: AccountPageMessage,
  },
) {
  static readonly layer = this.toLayer(({ commandId }) =>
    Effect.sleep(LINK_RESEND_WAIT).pipe(
      Effect.as(AccountPageMessage.CompletedWaitBeforeSendingLinkAgain({ commandId })),
    ),
  );
}

// AuthSession has logged the cause of every AuthenticationUnavailable before it reaches this handler.
export class ChangePassword extends Command.Service<ChangePassword>()(
  "@pourover/www-app/pages/account/command/ChangePassword",
  {
    args: { currentPassword: Password, newPassword: Password },
    success: AccountPageMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const authSession = yield* AuthSession;

      return ({ currentPassword, newPassword }) =>
        authSession.changePassword({ currentPassword, newPassword }).pipe(
          Effect.as(AccountPageMessage.SucceededChangePassword()),
          Effect.catchTags({
            WrongPassword: () => failedPasswordChange(PasswordChangeProblem.Wrong()),
            NoPassword: () => failedPasswordChange(PasswordChangeProblem.NoPassword()),
            PasswordRejected: () => failedPasswordChange(PasswordChangeProblem.Rejected()),
            TooManyRequests: () => failedPasswordChange(PasswordChangeProblem.TooManyRequests()),
            SessionEnded: () => failedPasswordChange(PasswordChangeProblem.SignedOut()),
            AuthenticationUnavailable: () => failedPasswordChange(PasswordChangeProblem.Unavailable()),
          }),
        );
    }),
  );
}

export class SignOutAfterDeletion extends Command.Service<SignOutAfterDeletion>()(
  "@pourover/www-app/pages/account/command/SignOutAfterDeletion",
  { success: AccountPageMessage },
) {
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
