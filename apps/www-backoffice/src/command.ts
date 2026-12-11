import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Command from "effect/ui/Command";

import * as Message from "./message.ts";
import { BackofficeSession } from "./service/BackofficeSession.ts";

/** Command that loads the signed-in backoffice owner's identity. */
export class LoadIdentity extends Command.Service<LoadIdentity>()("@pourover/www-backoffice/command/LoadIdentity", {
  success: Message.Message,
}) {
  /** Layer that resolves `LoadIdentity` through `BackofficeSession`. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const session = yield* BackofficeSession;

      return () =>
        session.identity.pipe(
          Effect.map((identity) => Message.Message.SucceededLoadIdentity({ identity })),
          Effect.catchTags({
            BackofficeUnauthorized: () =>
              Effect.succeed(Message.Message.FailedLoadIdentity({ problem: Message.IdentityProblem.SignedOut() })),
            BackofficeForbidden: () =>
              Effect.succeed(Message.Message.FailedLoadIdentity({ problem: Message.IdentityProblem.Denied() })),
            BackofficeUnavailable: () =>
              Effect.succeed(Message.Message.FailedLoadIdentity({ problem: Message.IdentityProblem.Unavailable() })),
          }),
        );
    }),
  );
}

/** Command that requests a backoffice sign-in magic link for an email address. */
export class SendMagicLink extends Command.Service<SendMagicLink>()("@pourover/www-backoffice/command/SendMagicLink", {
  args: { email: Schema.String },
  success: Message.Message,
}) {
  /** Layer that resolves `SendMagicLink` through `BackofficeSession`. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const session = yield* BackofficeSession;

      return (args) =>
        session.sendMagicLink({ email: args.email }).pipe(
          Effect.as(Message.Message.SucceededSendMagicLink({ email: args.email })),
          Effect.catchTags({
            BackofficeForbidden: () =>
              Effect.succeed(Message.Message.FailedSendMagicLink({ problem: Message.LoginProblem.Refused() })),
            BackofficeUnavailable: () =>
              Effect.succeed(Message.Message.FailedSendMagicLink({ problem: Message.LoginProblem.Unavailable() })),
          }),
        );
    }),
  );
}

/** Command that creates a passwordless employee account through the backoffice gateway. */
export class CreateEmployee extends Command.Service<CreateEmployee>()(
  "@pourover/www-backoffice/command/CreateEmployee",
  {
    args: { name: Schema.String, email: Schema.String },
    success: Message.Message,
  },
) {
  /** Layer that resolves `CreateEmployee` through `BackofficeSession`. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const session = yield* BackofficeSession;

      return (args) =>
        session.createEmployee({ name: args.name, email: args.email }).pipe(
          Effect.map((account) => Message.Message.SucceededCreateEmployee({ email: args.email, account })),
          Effect.catchTags({
            EmployeeAlreadyExists: (error) =>
              Effect.succeed(
                Message.Message.FailedCreateEmployee({
                  email: args.email,
                  problem: Message.CreationProblem.Duplicate({ userId: error.userId }),
                }),
              ),
            EmployeeInputInvalid: () =>
              Effect.succeed(
                Message.Message.FailedCreateEmployee({
                  email: args.email,
                  problem: Message.CreationProblem.Rejected(),
                }),
              ),
            EmployeeCreationUnavailable: () =>
              Effect.succeed(
                Message.Message.FailedCreateEmployee({
                  email: args.email,
                  problem: Message.CreationProblem.Uncertain(),
                }),
              ),
            BackofficeUnauthorized: () =>
              Effect.succeed(
                Message.Message.FailedCreateEmployee({
                  email: args.email,
                  problem: Message.CreationProblem.SignedOut(),
                }),
              ),
            BackofficeForbidden: () =>
              Effect.succeed(
                Message.Message.FailedCreateEmployee({
                  email: args.email,
                  problem: Message.CreationProblem.Denied(),
                }),
              ),
          }),
        );
    }),
  );
}

/** Command that ends the current backoffice owner session. */
export class SignOut extends Command.Service<SignOut>()("@pourover/www-backoffice/command/SignOut", {
  success: Message.Message,
}) {
  /** Layer that resolves `SignOut` through `BackofficeSession`. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const session = yield* BackofficeSession;

      return () =>
        session.signOut.pipe(
          Effect.as(Message.Message.SucceededSignOut()),
          Effect.catchTag("BackofficeUnavailable", () => Effect.succeed(Message.Message.FailedSignOut())),
        );
    }),
  );
}
