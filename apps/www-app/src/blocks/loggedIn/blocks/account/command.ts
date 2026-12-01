import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Dom } from "foldkit";

import { ClientCommandId, makeClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { UserId } from "@pourover/onboarding/UserId";

import { Password } from "../../../../domain/Password.ts";
import { accountRouter } from "../../../../route.ts";
import {
  AuthSession,
  type AuthenticationUnavailable,
  type EmailNotVerified,
  type InvalidCredentials,
} from "../../../../service/AuthSession.ts";
import { type DeletionFailure, Onboarding } from "../../../../service/Onboarding.ts";
import { AccountBlock } from "./block.ts";
import { Message } from "./message.ts";
import { PasswordChangeProblem, PasswordProblem, Problem } from "./model.ts";

export const PASSWORD_FIELD_ID = "reauthentication-password";

const LINK_RESEND_WAIT = Duration.seconds(30);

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

export const LoadSignedInEmail = AccountBlock.makeCommand("LoadSignedInEmail", {
  messages: [Message.SucceededLoadSignedInEmail, Message.FailedLoadSignedInEmail],
  handler: function* () {
    const authSession = yield* AuthSession;

    return () =>
      authSession.signedInEmail.pipe(
        Effect.map((maybeEmail) => Message.SucceededLoadSignedInEmail({ maybeEmail })),
        Effect.catchTag("AuthenticationUnavailable", () => Effect.succeed(Message.FailedLoadSignedInEmail())),
      );
  },
});

export const DeleteAccount = AccountBlock.makeCommand("DeleteAccount", {
  args: { userId: UserId, resend: Schema.Option(ClientCommandId) },
  messages: [Message.SucceededDeleteAccount, Message.FailedDeleteAccount],
  handler: function* () {
    const onboarding = yield* Onboarding;

    return ({ userId, resend }) =>
      Effect.gen(function* () {
        const commandId = yield* Option.match(resend, {
          onNone: () => makeClientCommandId(userId),
          onSome: Effect.succeed,
        });

        return yield* onboarding.deleteAccount({ userId, commandId }).pipe(
          Effect.as(Message.SucceededDeleteAccount()),
          Effect.catch((error) =>
            Effect.succeed(Message.FailedDeleteAccount({ problem: toProblem(error), commandId })),
          ),
        );
      });
  },
});

export const FocusPasswordField = AccountBlock.makeCommand("FocusPasswordField", {
  messages: [Message.CompletedFocusPasswordField],
  handler: function* () {
    return () =>
      Dom.focus(`#${PASSWORD_FIELD_ID}`).pipe(Effect.ignore, Effect.as(Message.CompletedFocusPasswordField()));
  },
});

export const SignInAgain = AccountBlock.makeCommand("SignInAgain", {
  args: { commandId: ClientCommandId, email: Schema.String, password: Password },
  messages: [Message.SucceededSignInAgain, Message.FailedSignInAgain],
  handler: function* () {
    const authSession = yield* AuthSession;

    return ({ commandId, email, password }) =>
      authSession.signIn({ credentials: { email, password }, callbackURL: accountRouter({ linkExpired: false }) }).pipe(
        Effect.as(Message.SucceededSignInAgain({ commandId })),
        Effect.catch((error) =>
          Effect.succeed(Message.FailedSignInAgain({ commandId, problem: toPasswordProblem(error) })),
        ),
      );
  },
});

export const SendSignInLink = AccountBlock.makeCommand("SendSignInLink", {
  args: { commandId: ClientCommandId, email: Schema.String },
  messages: [Message.SucceededSendSignInLink, Message.FailedSendSignInLink],
  handler: function* () {
    const authSession = yield* AuthSession;

    return ({ commandId, email }) =>
      authSession.sendMagicLink({ email, callbackURL: accountRouter({ linkExpired: false }) }).pipe(
        Effect.as(Message.SucceededSendSignInLink({ commandId })),
        Effect.catchTag("AuthenticationUnavailable", () => Effect.succeed(Message.FailedSendSignInLink({ commandId }))),
      );
  },
});

export const WaitBeforeSendingLinkAgain = AccountBlock.makeCommand("WaitBeforeSendingLinkAgain", {
  args: { commandId: ClientCommandId },
  messages: [Message.CompletedWaitBeforeSendingLinkAgain],
  handler: function* () {
    return ({ commandId }) =>
      Effect.sleep(LINK_RESEND_WAIT).pipe(Effect.as(Message.CompletedWaitBeforeSendingLinkAgain({ commandId })));
  },
});

// AuthSession has logged the cause of every AuthenticationUnavailable before it reaches this handler.
export const ChangePassword = AccountBlock.makeCommand("ChangePassword", {
  args: { currentPassword: Password, newPassword: Password },
  messages: [Message.SucceededChangePassword, Message.FailedChangePassword],
  handler: function* () {
    const authSession = yield* AuthSession;

    return ({ currentPassword, newPassword }) =>
      authSession.changePassword({ currentPassword, newPassword }).pipe(
        Effect.as(Message.SucceededChangePassword()),
        Effect.catch((error) =>
          Effect.succeed(
            Message.FailedChangePassword({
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
  },
});

export const SignOutAfterDeletion = AccountBlock.makeCommand("SignOutAfterDeletion", {
  messages: [Message.SucceededSignOutAfterDeletion, Message.FailedSignOutAfterDeletion],
  handler: function* () {
    const authSession = yield* AuthSession;

    return () =>
      authSession.signOut.pipe(
        Effect.as(Message.SucceededSignOutAfterDeletion()),
        Effect.catchTag("AuthenticationUnavailable", () => Effect.succeed(Message.FailedSignOutAfterDeletion())),
      );
  },
});
