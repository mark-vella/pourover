import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Command from "effect/ui/Command";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import * as Router from "effect/ui/Router";

import { Password } from "../../domain/Password.ts";
import { ResetToken } from "../../domain/ResetToken.ts";
import { ApplicationRoute, stopRemindersSearch } from "../../routes.ts";
import { AuthSession } from "../../service/AuthSession.ts";
import { LoginPageMessage } from "./message.ts";
import { AuthProblem, Mode } from "./model.ts";

const onboardingCallback = (stopReminders: boolean) =>
  ApplicationRoute.Onboarding.href({ search: stopRemindersSearch(stopReminders) });

/** Command that signs a client in with email and password. */
export class SignIn extends Command.Service<SignIn>()("@pourover/www-app/pages/login/command/SignIn", {
  args: { email: Schema.String, password: Password, stopReminders: Schema.Boolean },
  success: LoginPageMessage,
}) {
  /** Layer that wires `SignIn` to `AuthSession`. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const authSession = yield* AuthSession;

      return (args) =>
        authSession
          .signIn({
            credentials: { email: args.email, password: args.password },
            callbackURL: onboardingCallback(args.stopReminders),
          })
          .pipe(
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

/** Command that registers a new client account and triggers email verification. */
export class SignUp extends Command.Service<SignUp>()("@pourover/www-app/pages/login/command/SignUp", {
  args: { name: Schema.String, email: Schema.String, password: Password, stopReminders: Schema.Boolean },
  success: LoginPageMessage,
}) {
  /** Layer that wires `SignUp` to `AuthSession`. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const authSession = yield* AuthSession;

      return (args) =>
        authSession
          .signUp({
            registration: { name: args.name, email: args.email, password: args.password },
            callbackURL: onboardingCallback(args.stopReminders),
          })
          .pipe(
            Effect.as(LoginPageMessage.SucceededSignUp({ email: args.email })),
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

/** Command that sends a passwordless sign-in link to the visitor's email address. */
export class SendMagicLink extends Command.Service<SendMagicLink>()(
  "@pourover/www-app/pages/login/command/SendMagicLink",
  {
    args: { email: Schema.String, stopReminders: Schema.Boolean },
    success: LoginPageMessage,
  },
) {
  /** Layer that wires `SendMagicLink` to `AuthSession`. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const authSession = yield* AuthSession;

      return (args) =>
        authSession.sendMagicLink({ email: args.email, callbackURL: onboardingCallback(args.stopReminders) }).pipe(
          Effect.as(LoginPageMessage.SucceededSendMagicLink({ email: args.email })),
          Effect.catchTag("AuthenticationUnavailable", () =>
            Effect.succeed(LoginPageMessage.FailedSendMagicLink({ problem: AuthProblem.Unavailable() })),
          ),
        );
    }),
  );
}

// AuthSession has logged the cause of every AuthenticationUnavailable before it reaches these handlers.
/** Command that requests a password-reset email for the entered address. */
export class RequestPasswordReset extends Command.Service<RequestPasswordReset>()(
  "@pourover/www-app/pages/login/command/RequestPasswordReset",
  {
    args: { email: Schema.String },
    success: LoginPageMessage,
  },
) {
  /** Layer that wires `RequestPasswordReset` to `AuthSession`. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const authSession = yield* AuthSession;

      return (args) =>
        authSession.requestPasswordReset({ email: args.email }).pipe(
          Effect.as(LoginPageMessage.SucceededRequestPasswordReset({ email: args.email })),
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

/** Command that completes a password reset using the redacted reset token and new password. */
export class ResetPassword extends Command.Service<ResetPassword>()(
  "@pourover/www-app/pages/login/command/ResetPassword",
  {
    args: { token: ResetToken, newPassword: Password },
    success: LoginPageMessage,
  },
) {
  /** Layer that wires `ResetPassword` to `AuthSession`. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const authSession = yield* AuthSession;

      return (args) =>
        authSession.resetPassword({ token: args.token, newPassword: args.newPassword }).pipe(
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

/** Creates a navigation command that replaces the spent reset-link address with `/login`. */
export const leaveResetPage = () => Router.replace(ApplicationRoute, ApplicationRoute.Login()).pipe(Command.asNoop);

/** Element ref for the sign-up name input. */
export const NameField = Html.ref("LoginName", "input");

/** Element ref for the login email input. */
export const EmailField = Html.ref("LoginEmail", "input");

/** Element ref for the login password input. */
export const PasswordField = Html.ref("LoginPassword", "input");

const firstField = (mode: Mode) =>
  Mode.match(mode, {
    SignIn: () => EmailField,
    SignUp: () => NameField,
    RequestReset: () => EmailField,
    ChooseNewPassword: () => PasswordField,
  });

/** Creates a focus command targeting the first input shown for `mode`. */
export const focusFirstField = (mode: Mode) => HtmlCommand.Focus.make({ ref: firstField(mode) }).pipe(Command.asNoop);
