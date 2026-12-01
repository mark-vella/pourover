import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Schema from "effect/Schema";
import { Dom } from "foldkit";
import { replaceUrl } from "foldkit/navigation";

import { Password } from "../../../../domain/Password.ts";
import { ResetToken } from "../../../../domain/ResetToken.ts";
import { loginRouter, onboardingRouter } from "../../../../route.ts";
import { AuthSession } from "../../../../service/AuthSession.ts";
import { LoginBlock } from "./block.ts";
import { Message } from "./message.ts";
import { AuthProblem } from "./model.ts";

export const SignIn = LoginBlock.makeCommand("SignIn", {
  args: { email: Schema.String, password: Password, stopReminders: Schema.Boolean },
  messages: [Message.SucceededSignIn, Message.FailedSignIn],
  handler: function* () {
    const authSession = yield* AuthSession;

    return ({ stopReminders, ...credentials }) =>
      authSession.signIn({ credentials, callbackURL: onboardingRouter({ stopReminders }) }).pipe(
        Effect.map((actor) => Message.SucceededSignIn({ actor })),
        Effect.catch((error) =>
          Effect.succeed(
            Message.FailedSignIn({
              problem: Match.valueTags(error, {
                InvalidCredentials: () => AuthProblem.InvalidCredentials(),
                EmailNotVerified: () => AuthProblem.EmailNotVerified(),
                AuthenticationUnavailable: () => AuthProblem.Unavailable(),
              }),
            }),
          ),
        ),
      );
  },
});

export const SignUp = LoginBlock.makeCommand("SignUp", {
  args: { name: Schema.String, email: Schema.String, password: Password, stopReminders: Schema.Boolean },
  messages: [Message.SucceededSignUp, Message.FailedSignUp],
  handler: function* () {
    const authSession = yield* AuthSession;

    return ({ stopReminders, ...registration }) =>
      authSession.signUp({ registration, callbackURL: onboardingRouter({ stopReminders }) }).pipe(
        Effect.as(Message.SucceededSignUp({ email: registration.email })),
        Effect.catch((error) =>
          Effect.succeed(
            Message.FailedSignUp({
              problem: Match.valueTags(error, {
                SignUpRejected: () => AuthProblem.SignUpRejected(),
                AuthenticationUnavailable: () => AuthProblem.Unavailable(),
              }),
            }),
          ),
        ),
      );
  },
});

export const SendMagicLink = LoginBlock.makeCommand("SendMagicLink", {
  args: { email: Schema.String, stopReminders: Schema.Boolean },
  messages: [Message.SucceededSendMagicLink, Message.FailedSendMagicLink],
  handler: function* () {
    const authSession = yield* AuthSession;

    return ({ email, stopReminders }) =>
      authSession.sendMagicLink({ email, callbackURL: onboardingRouter({ stopReminders }) }).pipe(
        Effect.as(Message.SucceededSendMagicLink({ email })),
        Effect.catchTag("AuthenticationUnavailable", () =>
          Effect.succeed(Message.FailedSendMagicLink({ problem: AuthProblem.Unavailable() })),
        ),
      );
  },
});

// AuthSession has logged the cause of every AuthenticationUnavailable before it reaches these handlers.
export const RequestPasswordReset = LoginBlock.makeCommand("RequestPasswordReset", {
  args: { email: Schema.String },
  messages: [Message.SucceededRequestPasswordReset, Message.FailedRequestPasswordReset],
  handler: function* () {
    const authSession = yield* AuthSession;

    return ({ email }) =>
      authSession.requestPasswordReset({ email }).pipe(
        Effect.as(Message.SucceededRequestPasswordReset({ email })),
        Effect.catch((error) =>
          Effect.succeed(
            Message.FailedRequestPasswordReset({
              problem: Match.valueTags(error, {
                TooManyRequests: () => AuthProblem.TooManyRequests(),
                AuthenticationUnavailable: () => AuthProblem.Unavailable(),
              }),
            }),
          ),
        ),
      );
  },
});

export const ResetPassword = LoginBlock.makeCommand("ResetPassword", {
  args: { token: ResetToken, newPassword: Password },
  messages: [Message.SucceededResetPassword, Message.FailedResetPassword],
  handler: function* () {
    const authSession = yield* AuthSession;

    return ({ token, newPassword }) =>
      authSession.resetPassword({ token, newPassword }).pipe(
        Effect.as(Message.SucceededResetPassword()),
        Effect.catch((error) =>
          Effect.succeed(
            Message.FailedResetPassword({
              problem: Match.valueTags(error, {
                ResetLinkInvalid: () => AuthProblem.ResetLinkInvalid(),
                PasswordRejected: () => AuthProblem.PasswordRejected(),
                TooManyRequests: () => AuthProblem.TooManyRequests(),
                AuthenticationUnavailable: () => AuthProblem.Unavailable(),
              }),
            }),
          ),
        ),
      );
  },
});

/** Leaves the spent link's address, so a reload shows the sign-in form rather than a used token. */
export const LeaveResetPage = LoginBlock.makeCommand("LeaveResetPage", {
  messages: [Message.CompletedLeaveResetPage],
  handler: function* () {
    return () => replaceUrl(loginRouter({ stopReminders: false })).pipe(Effect.as(Message.CompletedLeaveResetPage()));
  },
});

export const FocusFirstField = LoginBlock.makeCommand("FocusFirstField", {
  args: { id: Schema.String },
  messages: [Message.CompletedFocusFirstField],
  handler: function* () {
    return ({ id }) => Dom.focus(`#${id}`).pipe(Effect.ignore, Effect.as(Message.CompletedFocusFirstField()));
  },
});
