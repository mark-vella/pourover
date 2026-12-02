import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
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
          Effect.catch((error) =>
            Effect.succeed(
              Message.FailedLoadIdentity({
                problem: Match.valueTags(error, {
                  BackofficeUnauthorized: () => IdentityProblem.SignedOut(),
                  BackofficeForbidden: () => IdentityProblem.Denied(),
                  BackofficeUnavailable: () => IdentityProblem.Unavailable(),
                }),
              }),
            ),
          ),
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
          Effect.catch((error) =>
            Effect.succeed(
              Message.FailedSendMagicLink({
                problem: Match.valueTags(error, {
                  BackofficeForbidden: () => LoginProblem.Refused(),
                  BackofficeUnavailable: () => LoginProblem.Unavailable(),
                }),
              }),
            ),
          ),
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
          Effect.catch((error) =>
            Effect.succeed(
              Message.FailedCreateEmployee({
                email,
                problem: Match.valueTags(error, {
                  EmployeeAlreadyExists: ({ userId }) => CreationProblem.Duplicate({ userId }),
                  EmployeeInputInvalid: () => CreationProblem.Rejected(),
                  EmployeeCreationUnavailable: () => CreationProblem.Uncertain(),
                  BackofficeUnauthorized: () => CreationProblem.SignedOut(),
                  BackofficeForbidden: () => CreationProblem.Denied(),
                }),
              }),
            ),
          ),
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
