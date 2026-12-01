import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Schema from "effect/Schema";
import { load, pushUrl } from "foldkit/navigation";

import { ApplicationBlock } from "./block.ts";
import { CreationProblem, IdentityProblem, LoginProblem, Message } from "./message.ts";
import { BackofficeSession } from "./service/BackofficeSession.ts";

export const NavigateInternal = ApplicationBlock.makeCommand("NavigateInternal", {
  args: { url: Schema.String },
  messages: [Message.CompletedNavigateInternal],
  handler: function* () {
    return ({ url }) => pushUrl(url).pipe(Effect.as(Message.CompletedNavigateInternal()));
  },
});

export const LoadExternal = ApplicationBlock.makeCommand("LoadExternal", {
  args: { href: Schema.String },
  messages: [Message.CompletedLoadExternal],
  handler: function* () {
    return ({ href }) => load(href).pipe(Effect.as(Message.CompletedLoadExternal()));
  },
});

export const LoadIdentity = ApplicationBlock.makeCommand("LoadIdentity", {
  messages: [Message.SucceededLoadIdentity, Message.FailedLoadIdentity],
  handler: function* () {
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
  },
});

export const SendMagicLink = ApplicationBlock.makeCommand("SendMagicLink", {
  args: { email: Schema.String },
  messages: [Message.SucceededSendMagicLink, Message.FailedSendMagicLink],
  handler: function* () {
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
  },
});

export const CreateEmployee = ApplicationBlock.makeCommand("CreateEmployee", {
  args: { name: Schema.String, email: Schema.String },
  messages: [Message.SucceededCreateEmployee, Message.FailedCreateEmployee],
  handler: function* () {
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
  },
});

export const SignOut = ApplicationBlock.makeCommand("SignOut", {
  messages: [Message.SucceededSignOut, Message.FailedSignOut],
  handler: function* () {
    const session = yield* BackofficeSession;

    return () =>
      session.signOut.pipe(
        Effect.as(Message.SucceededSignOut()),
        Effect.catchTag("BackofficeUnavailable", () => Effect.succeed(Message.FailedSignOut())),
      );
  },
});
