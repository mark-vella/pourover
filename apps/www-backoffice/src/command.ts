import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as Command from "@effect/ui/Command";

import { CreationProblem, IdentityProblem, LoginProblem, Message } from "./message.ts";
import { BackofficeSession } from "./service/BackofficeSession.ts";

export class LoadIdentity extends Command.Service<LoadIdentity>()("@pourover/www-backoffice/command/LoadIdentity", {
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const session = yield* BackofficeSession;

      return () =>
        session.identity.pipe(
          Effect.map((identity) => Message.SucceededLoadIdentity({ identity })),
          Effect.catchTags({
            BackofficeUnauthorized: () =>
              Effect.succeed(Message.FailedLoadIdentity({ problem: IdentityProblem.SignedOut() })),
            BackofficeForbidden: () =>
              Effect.succeed(Message.FailedLoadIdentity({ problem: IdentityProblem.Denied() })),
            BackofficeUnavailable: () =>
              Effect.succeed(Message.FailedLoadIdentity({ problem: IdentityProblem.Unavailable() })),
          }),
        );
    }),
  );
}

export class SendMagicLink extends Command.Service<SendMagicLink>()("@pourover/www-backoffice/command/SendMagicLink", {
  args: { email: Schema.String },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const session = yield* BackofficeSession;

      return ({ email }) =>
        session.sendMagicLink({ email }).pipe(
          Effect.as(Message.SucceededSendMagicLink({ email })),
          Effect.catchTags({
            BackofficeForbidden: () => Effect.succeed(Message.FailedSendMagicLink({ problem: LoginProblem.Refused() })),
            BackofficeUnavailable: () =>
              Effect.succeed(Message.FailedSendMagicLink({ problem: LoginProblem.Unavailable() })),
          }),
        );
    }),
  );
}

export class CreateEmployee extends Command.Service<CreateEmployee>()(
  "@pourover/www-backoffice/command/CreateEmployee",
  {
    args: { name: Schema.String, email: Schema.String },
    success: Message,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const session = yield* BackofficeSession;

      return ({ name, email }) =>
        session.createEmployee({ name, email }).pipe(
          Effect.map((account) => Message.SucceededCreateEmployee({ email, account })),
          Effect.catchTags({
            EmployeeAlreadyExists: ({ userId }) =>
              Effect.succeed(Message.FailedCreateEmployee({ email, problem: CreationProblem.Duplicate({ userId }) })),
            EmployeeInputInvalid: () =>
              Effect.succeed(Message.FailedCreateEmployee({ email, problem: CreationProblem.Rejected() })),
            EmployeeCreationUnavailable: () =>
              Effect.succeed(Message.FailedCreateEmployee({ email, problem: CreationProblem.Uncertain() })),
            BackofficeUnauthorized: () =>
              Effect.succeed(Message.FailedCreateEmployee({ email, problem: CreationProblem.SignedOut() })),
            BackofficeForbidden: () =>
              Effect.succeed(Message.FailedCreateEmployee({ email, problem: CreationProblem.Denied() })),
          }),
        );
    }),
  );
}

export class SignOut extends Command.Service<SignOut>()("@pourover/www-backoffice/command/SignOut", {
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const session = yield* BackofficeSession;

      return () =>
        session.signOut.pipe(
          Effect.as(Message.SucceededSignOut()),
          Effect.catchTag("BackofficeUnavailable", () => Effect.succeed(Message.FailedSignOut())),
        );
    }),
  );
}
