import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as Command from "@effect/ui/Command";
import * as Html from "@effect/ui/html/Html";
import * as HtmlCommand from "@effect/ui/html/HtmlCommand";

import { ClientCommandId, makeClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { UserId } from "@pourover/onboarding/UserId";

import { Password } from "../../domain/Password.ts";
import { ApplicationRoute } from "../../routes.ts";
import {
  AuthSession,
  type AuthenticationUnavailable,
  type EmailNotVerified,
  type InvalidCredentials,
} from "../../service/AuthSession.ts";
import { type DeletionFailure, Onboarding } from "../../service/Onboarding.ts";
import { AccountPageMessage } from "./message.ts";
import { PasswordChangeProblem, PasswordProblem, Problem } from "./model.ts";

export const PASSWORD_FIELD_ID = "reauthentication-password";

const LINK_RESEND_WAIT = Duration.seconds(30);

/** Where a sign-in again, by password or by link, lands: this page. */
const accountCallback = () => ApplicationRoute.Account.href();

const toProblem = (error: DeletionFailure): Problem =>
  Match.valueTags(error, {
    OnboardingForbidden: () => Problem.Forbidden(),
    ReauthenticationRequired: () => Problem.ReauthenticationRequired(),
    Unauthorized: () => Problem.SignedOut(),
    AuthenticationUnavailable: () => Problem.Unavailable(),
    OnboardingUnavailable: () => Problem.Unavailable(),
  });

const toPasswordProblem = (error: InvalidCredentials | EmailNotVerified | AuthenticationUnavailable): PasswordProblem =>
  Match.valueTags(error, {
    InvalidCredentials: () => PasswordProblem.Wrong(),
    EmailNotVerified: () => PasswordProblem.Unverified(),
    AuthenticationUnavailable: () => PasswordProblem.Unchecked(),
  });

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
            Effect.catch((error) =>
              Effect.succeed(AccountPageMessage.FailedDeleteAccount({ problem: toProblem(error), commandId })),
            ),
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
          Effect.catch((error) =>
            Effect.succeed(AccountPageMessage.FailedSignInAgain({ commandId, problem: toPasswordProblem(error) })),
          ),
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
          Effect.catch((error) =>
            Effect.succeed(
              AccountPageMessage.FailedChangePassword({
                problem: Match.valueTags(error, {
                  WrongPassword: () => PasswordChangeProblem.Wrong(),
                  NoPassword: () => PasswordChangeProblem.NoPassword(),
                  PasswordRejected: () => PasswordChangeProblem.Rejected(),
                  TooManyRequests: () => PasswordChangeProblem.TooManyRequests(),
                  SessionEnded: () => PasswordChangeProblem.SignedOut(),
                  AuthenticationUnavailable: () => PasswordChangeProblem.Unavailable(),
                }),
              }),
            ),
          ),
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
