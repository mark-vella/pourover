import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as Command from "@effect/ui/Command";
import * as Html from "@effect/ui/html/Html";
import * as HtmlCommand from "@effect/ui/html/HtmlCommand";
import * as Router from "@effect/ui/Router";

import { Password } from "../../domain/Password.ts";
import { ResetToken } from "../../domain/ResetToken.ts";
import { ApplicationRoute, stopRemindersSearch } from "../../routes.ts";
import { AuthSession } from "../../service/AuthSession.ts";
import { LoginPageMessage } from "./message.ts";
import { AuthProblem, Mode } from "./model.ts";

/** Where a verification or sign-in link lands: the onboarding page, keeping a reminder stop. */
const onboardingCallback = (stopReminders: boolean) =>
  ApplicationRoute.Onboarding.href({ search: stopRemindersSearch(stopReminders) });

export class SignIn extends Command.Service<SignIn>()("@pourover/www-app/pages/login/command/SignIn", {
  args: { email: Schema.String, password: Password, stopReminders: Schema.Boolean },
  success: LoginPageMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const authSession = yield* AuthSession;

      return ({ stopReminders, ...credentials }) =>
        authSession.signIn({ credentials, callbackURL: onboardingCallback(stopReminders) }).pipe(
          Effect.map((actor) => LoginPageMessage.SucceededSignIn({ actor })),
          Effect.catchTags({
            InvalidCredentials: () =>
              Effect.succeed(LoginPageMessage.FailedSignIn({ problem: AuthProblem.InvalidCredentials() })),
            EmailNotVerified: () =>
              Effect.succeed(LoginPageMessage.FailedSignIn({ problem: AuthProblem.EmailNotVerified() })),
            AuthenticationUnavailable: () =>
              Effect.succeed(LoginPageMessage.FailedSignIn({ problem: AuthProblem.Unavailable() })),
          }),
        );
    }),
  );
}

export class SignUp extends Command.Service<SignUp>()("@pourover/www-app/pages/login/command/SignUp", {
  args: { name: Schema.String, email: Schema.String, password: Password, stopReminders: Schema.Boolean },
  success: LoginPageMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const authSession = yield* AuthSession;

      return ({ stopReminders, ...registration }) =>
        authSession.signUp({ registration, callbackURL: onboardingCallback(stopReminders) }).pipe(
          Effect.as(LoginPageMessage.SucceededSignUp({ email: registration.email })),
          Effect.catchTags({
            SignUpRejected: () =>
              Effect.succeed(LoginPageMessage.FailedSignUp({ problem: AuthProblem.SignUpRejected() })),
            AuthenticationUnavailable: () =>
              Effect.succeed(LoginPageMessage.FailedSignUp({ problem: AuthProblem.Unavailable() })),
          }),
        );
    }),
  );
}

export class SendMagicLink extends Command.Service<SendMagicLink>()(
  "@pourover/www-app/pages/login/command/SendMagicLink",
  {
    args: { email: Schema.String, stopReminders: Schema.Boolean },
    success: LoginPageMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const authSession = yield* AuthSession;

      return ({ email, stopReminders }) =>
        authSession.sendMagicLink({ email, callbackURL: onboardingCallback(stopReminders) }).pipe(
          Effect.as(LoginPageMessage.SucceededSendMagicLink({ email })),
          Effect.catchTag("AuthenticationUnavailable", () =>
            Effect.succeed(LoginPageMessage.FailedSendMagicLink({ problem: AuthProblem.Unavailable() })),
          ),
        );
    }),
  );
}

// AuthSession has logged the cause of every AuthenticationUnavailable before it reaches these handlers.
export class RequestPasswordReset extends Command.Service<RequestPasswordReset>()(
  "@pourover/www-app/pages/login/command/RequestPasswordReset",
  {
    args: { email: Schema.String },
    success: LoginPageMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const authSession = yield* AuthSession;

      return ({ email }) =>
        authSession.requestPasswordReset({ email }).pipe(
          Effect.as(LoginPageMessage.SucceededRequestPasswordReset({ email })),
          Effect.catchTags({
            TooManyRequests: () =>
              Effect.succeed(LoginPageMessage.FailedRequestPasswordReset({ problem: AuthProblem.TooManyRequests() })),
            AuthenticationUnavailable: () =>
              Effect.succeed(LoginPageMessage.FailedRequestPasswordReset({ problem: AuthProblem.Unavailable() })),
          }),
        );
    }),
  );
}

export class ResetPassword extends Command.Service<ResetPassword>()(
  "@pourover/www-app/pages/login/command/ResetPassword",
  {
    args: { token: ResetToken, newPassword: Password },
    success: LoginPageMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const authSession = yield* AuthSession;

      return ({ token, newPassword }) =>
        authSession.resetPassword({ token, newPassword }).pipe(
          Effect.as(LoginPageMessage.SucceededResetPassword()),
          Effect.catchTags({
            ResetLinkInvalid: () =>
              Effect.succeed(LoginPageMessage.FailedResetPassword({ problem: AuthProblem.ResetLinkInvalid() })),
            PasswordRejected: () =>
              Effect.succeed(LoginPageMessage.FailedResetPassword({ problem: AuthProblem.PasswordRejected() })),
            TooManyRequests: () =>
              Effect.succeed(LoginPageMessage.FailedResetPassword({ problem: AuthProblem.TooManyRequests() })),
            AuthenticationUnavailable: () =>
              Effect.succeed(LoginPageMessage.FailedResetPassword({ problem: AuthProblem.Unavailable() })),
          }),
        );
    }),
  );
}

/** Leaves the spent link's address, so a reload shows the sign-in form rather than a used token. */
export const leaveResetPage = () => Router.replace(ApplicationRoute, ApplicationRoute.Login()).pipe(Command.asNoop);

export const NameField = Html.ref("LoginName", "input");

export const EmailField = Html.ref("LoginEmail", "input");

export const PasswordField = Html.ref("LoginPassword", "input");

/** The field a mode's form starts with. */
const firstField = (mode: Mode) =>
  Mode.match(mode, {
    SignIn: () => EmailField,
    SignUp: () => NameField,
    RequestReset: () => EmailField,
    ChooseNewPassword: () => PasswordField,
  });

export const focusFirstField = (mode: Mode) => HtmlCommand.Focus.make({ ref: firstField(mode) }).pipe(Command.asNoop);
