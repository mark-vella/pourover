import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as OtlpResource from "effect/observability/OtlpResource";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";
import * as MessageLog from "effect/ui/MessageLog";

import { expect, it } from "@effect/vitest";

import { AuthenticationUnavailable } from "@pourover/api/Me";
import { ReauthenticationRequired } from "@pourover/onboarding/Client/ReauthenticationRequired.rejection";
import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { OnboardingForbidden } from "@pourover/onboarding/OnboardingForbidden.rejection";
import { Unauthorized } from "@pourover/onboarding/Session.middleware";
import { UserId } from "@pourover/onboarding/UserId";

import { redactPassword } from "../../domain/Password.ts";
import * as AuthSessionModule from "../../service/AuthSession.ts";
import * as OnboardingModule from "../../service/Onboarding.ts";
import * as AccountCommand from "./command.ts";
import { AccountPageMessage as Message } from "./message.ts";
import * as Model from "./model.ts";

const EffectsLayer = Layer.mergeAll(
  AccountCommand.LoadSignedInEmail.layer,
  AccountCommand.DeleteAccount.layer,
  AccountCommand.SignInAgain.layer,
  AccountCommand.SendSignInLink.layer,
  AccountCommand.WaitBeforeSendingLinkAgain.layer,
  AccountCommand.SignOutAfterDeletion.layer,
  AccountCommand.ChangePassword.layer,
);

const userId = UserId.make("u-sam");

const resendId = ClientCommandId.make("u-sam:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");

const ownFreshId = /^u-sam:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const unused = Effect.die("not used by this test");

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

type Sent = { readonly target: UserId; readonly commandId: string };

type Handled = Readonly<{
  deleteAccount?:
    | ((target: UserId, commandId: ClientCommandId) => Effect.Effect<void, OnboardingModule.DeletionFailure>)
    | undefined;
  signIn?: AuthSessionModule.AuthSessionService["signIn"] | undefined;
  sendMagicLink?: AuthSessionModule.AuthSessionService["sendMagicLink"] | undefined;
  signOut?: Effect.Effect<void, AuthenticationUnavailable> | undefined;
  signedInEmail?: Effect.Effect<Option.Option<string>, AuthenticationUnavailable> | undefined;
  changePassword?: AuthSessionModule.AuthSessionService["changePassword"] | undefined;
}>;

const handling = (overrides: Handled) => {
  const {
    deleteAccount = () => unused,
    signIn = () => unused,
    sendMagicLink = () => unused,
    signOut = unused,
    signedInEmail = unused,
    changePassword = () => unused,
  } = overrides;

  return EffectsLayer.pipe(
    Layer.provide(
      Layer.succeed(OnboardingModule.Onboarding, {
        start: () => unused,
        saveProfile: () => unused,
        acceptTerms: () => unused,
        submit: () => unused,
        stopReminders: () => unused,
        deleteAccount: (input) =>
          deleteAccount(input.userId, input.commandId).pipe(Effect.as({ state: "not-started", next: [] } as const)),
      }),
    ),
    Layer.provide(
      Layer.succeed(AuthSessionModule.AuthSession, {
        current: unused,
        signIn,
        signUp: () => unused,
        sendMagicLink,
        signOut,
        signedInEmail,
        requestPasswordReset: () => unused,
        resetPassword: () => unused,
        changePassword,
      }),
    ),
  );
};

const withContext =
  <ROut>(layer: Layer.Layer<ROut>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(Layer.build(layer), (context) => Effect.provideContext(effect, context));

const recording = (sent: globalThis.Array<Sent>) =>
  handling({ deleteAccount: (target, commandId) => Effect.sync(() => sent.push({ target, commandId })) });

it.effect("a first deletion goes out for the user's own workflow under a fresh id of the user's own", () =>
  Effect.gen(function* () {
    const sent: globalThis.Array<Sent> = [];

    const results = yield* Effect.forEach(
      [1, 2],
      () => AccountCommand.DeleteAccount.make({ userId, resend: Option.none() }).effect,
      {
        concurrency: 1,
      },
    ).pipe(withContext(recording(sent)));

    const [first, second] = Array.map(sent, (entry) => entry.commandId);

    expect({
      results,
      targets: Array.map(sent, (entry) => entry.target),
      ownFresh: Array.map(sent, (entry) => ownFreshId.test(entry.commandId)),
      distinct: first !== second,
    }).toStrictEqual({
      results: [Message.SucceededDeleteAccount(), Message.SucceededDeleteAccount()],
      targets: [userId, userId],
      ownFresh: [true, true],
      distinct: true,
    });
  }),
);

it.effect("a resent deletion goes out under the id it was first sent with", () =>
  Effect.gen(function* () {
    const sent: globalThis.Array<Sent> = [];

    const result = yield* AccountCommand.DeleteAccount.make({ userId, resend: Option.some(resendId) }).effect.pipe(
      withContext(recording(sent)),
    );

    expect({ result, sent }).toStrictEqual({
      result: Message.SucceededDeleteAccount(),
      sent: [{ target: userId, commandId: "u-sam:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d" }],
    });
  }),
);

it.effect("a failed deletion reports its problem by tag and the id it was sent under", () =>
  Effect.gen(function* () {
    const failingWith = (error: OnboardingModule.DeletionFailure) =>
      AccountCommand.DeleteAccount.make({ userId, resend: Option.some(resendId) }).effect.pipe(
        withContext(handling({ deleteAccount: () => error })),
      );

    const lost = yield* failingWith(OnboardingModule.OnboardingUnavailable.make({}));
    const forbidden = yield* failingWith(OnboardingForbidden.make({}));
    const signedOut = yield* failingWith(Unauthorized.make({}));
    const stale = yield* failingWith(ReauthenticationRequired.make({}));

    expect({ lost, forbidden, signedOut, stale }).toStrictEqual({
      lost: Message.FailedDeleteAccount({ problem: Model.Problem.Unavailable(), commandId: resendId }),
      forbidden: Message.FailedDeleteAccount({ problem: Model.Problem.Forbidden(), commandId: resendId }),
      signedOut: Message.FailedDeleteAccount({ problem: Model.Problem.SignedOut(), commandId: resendId }),
      stale: Message.FailedDeleteAccount({ problem: Model.Problem.ReauthenticationRequired(), commandId: resendId }),
    });
  }),
);

it.effect("reading who is signed in reports the email, no session, or a failed read", () =>
  Effect.gen(function* () {
    const reading = (signedInEmail: Effect.Effect<Option.Option<string>, AuthenticationUnavailable>) =>
      AccountCommand.LoadSignedInEmail.make().effect.pipe(withContext(handling({ signedInEmail })));

    const signedIn = yield* reading(Effect.succeedSome("sam@example.com"));
    const signedOut = yield* reading(Effect.succeedNone);
    const failed = yield* reading(AuthenticationUnavailable.make({}));

    expect({ signedIn, signedOut, failed }).toStrictEqual({
      signedIn: Message.SucceededLoadSignedInEmail({ maybeEmail: Option.some("sam@example.com") }),
      signedOut: Message.SucceededLoadSignedInEmail({ maybeEmail: Option.none() }),
      failed: Message.FailedLoadSignedInEmail(),
    });
  }),
);

it.effect("signing in again sends the signed-in address and the typed password, back to the account page", () =>
  Effect.gen(function* () {
    const sent: globalThis.Array<{
      readonly email: string;
      readonly password: string;
      readonly callbackURL: string;
    }> = [];

    const result = yield* AccountCommand.SignInAgain.make({
      commandId: resendId,
      email: "sam@example.com",
      password: redactPassword("correct horse"),
    }).effect.pipe(
      withContext(
        handling({
          signIn: (input) =>
            Effect.sync(() =>
              sent.push({
                email: input.credentials.email,
                password: Redacted.value(input.credentials.password),
                callbackURL: input.callbackURL,
              }),
            ).pipe(Effect.as({ userId, role: "client", status: "created" } as const)),
        }),
      ),
    );

    expect({ result, sent }).toStrictEqual({
      result: Message.SucceededSignInAgain({ commandId: resendId }),
      sent: [{ email: "sam@example.com", password: "correct horse", callbackURL: "/account" }],
    });
  }),
);

it.effect("a refused sign-in again reports a wrong password, an unverified address and one it could not check", () =>
  Effect.gen(function* () {
    const failingWith = (
      error: AuthSessionModule.InvalidCredentials | AuthSessionModule.EmailNotVerified | AuthenticationUnavailable,
    ) =>
      AccountCommand.SignInAgain.make({
        commandId: resendId,
        email: "sam@example.com",
        password: redactPassword("wrong horse"),
      }).effect.pipe(withContext(handling({ signIn: () => error })));

    const wrong = yield* failingWith(AuthSessionModule.InvalidCredentials.make({}));
    const unverified = yield* failingWith(AuthSessionModule.EmailNotVerified.make({}));
    const unavailable = yield* failingWith(AuthenticationUnavailable.make({}));

    expect({ wrong, unverified, unavailable }).toStrictEqual({
      wrong: Message.FailedSignInAgain({ commandId: resendId, problem: Model.PasswordProblem.Wrong() }),
      unverified: Message.FailedSignInAgain({ commandId: resendId, problem: Model.PasswordProblem.Unverified() }),
      unavailable: Message.FailedSignInAgain({ commandId: resendId, problem: Model.PasswordProblem.Unchecked() }),
    });
  }),
);

it.effect("a password change reports each refusal as its own problem", () =>
  Effect.gen(function* () {
    const changing = AccountCommand.ChangePassword.make({
      currentPassword: redactPassword("correct horse"),
      newPassword: redactPassword("staple tram ladder"),
    });

    const changed = yield* changing.effect.pipe(withContext(handling({ changePassword: () => Effect.void })));

    const refused = yield* Effect.forEach(
      [
        AuthSessionModule.WrongPassword.make({}),
        AuthSessionModule.NoPassword.make({}),
        AuthSessionModule.PasswordRejected.make({}),
        AuthSessionModule.TooManyRequests.make({}),
        AuthSessionModule.SessionEnded.make({}),
        AuthenticationUnavailable.make({}),
      ],
      (error) => changing.effect.pipe(withContext(handling({ changePassword: () => error }))),
      { concurrency: 1 },
    );

    expect({ changed, refused }).toStrictEqual({
      changed: Message.SucceededChangePassword(),
      refused: [
        Message.FailedChangePassword({ problem: Model.PasswordChangeProblem.Wrong() }),
        Message.FailedChangePassword({ problem: Model.PasswordChangeProblem.NoPassword() }),
        Message.FailedChangePassword({ problem: Model.PasswordChangeProblem.Rejected() }),
        Message.FailedChangePassword({ problem: Model.PasswordChangeProblem.TooManyRequests() }),
        Message.FailedChangePassword({ problem: Model.PasswordChangeProblem.SignedOut() }),
        Message.FailedChangePassword({ problem: Model.PasswordChangeProblem.Unavailable() }),
      ],
    });
  }),
);

it.effect("a password change keeps both passwords out of its span and its recorded arguments", () =>
  Effect.gen(function* () {
    const marker = "marker-s2-change";
    const spans: globalThis.Array<Tracer.NativeSpan> = [];

    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);

        return span;
      },
    });

    const changing = AccountCommand.ChangePassword.make({
      currentPassword: redactPassword(`${marker}-current`),
      newPassword: redactPassword(`${marker}-new`),
    });

    const app = "https://app.test";
    const bodies: globalThis.Array<string> = [];

    const http = HttpClient.make((request) =>
      Effect.gen(function* () {
        if (Predicate.isTagged(request.body, "Uint8Array")) {
          bodies.push(new TextDecoder().decode(request.body.body));
        }

        const encoded = yield* encodeJson({});

        return HttpClientResponse.fromWeb(
          request,
          new Response(encoded, { status: 200, headers: { "content-type": "application/json" } }),
        );
      }).pipe(Effect.orDie),
    );

    const result = yield* changing.effect.pipe(
      withContext(
        AccountCommand.ChangePassword.layer.pipe(
          Layer.provide(AuthSessionModule.AuthSession.layerAt(app)),
          Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
        ),
      ),
      Effect.provideService(Tracer.Tracer, tracer),
    );

    const exported = Array.map(spans, (span) => ({
      name: span.name,
      attributes: OtlpResource.entriesToAttributes(span.attributes),
    }));

    // What the message log, and so DevTools, records of the Command. Effect UI's own span of a run records its
    // path and mode, not its args (`effect/src/ui/internal/commandRun.ts:216-227`).
    const encoded = MessageLog.encodeCommand(changing);
    const logged = { name: encoded.name, args: encoded.args };
    const recorded = yield* encodeJson([exported, logged]);

    expect({
      result,
      bodies,
      spanNames: Array.map(exported, (span) => span.name),
      logged,
      recordsMarker: Function.pipe(recorded, String.includes(marker)),
    }).toStrictEqual({
      result: Message.SucceededChangePassword(),
      bodies: [`{"currentPassword":"${marker}-current","newPassword":"${marker}-new"}`],
      spanNames: ["AuthSession.changePassword", "POST"],
      logged: {
        name: "@pourover/www-app/pages/account/command/ChangePassword",
        args: { currentPassword: { "~redacted": true }, newPassword: { "~redacted": true } },
      },
      recordsMarker: false,
    });
  }),
);

it.effect(
  "the sign-in link goes to the signed-in address and returns to the account page, or reports a failed send",
  () =>
    Effect.gen(function* () {
      const sent: globalThis.Array<readonly [string, string]> = [];

      const sending = (outcome: Effect.Effect<void, AuthenticationUnavailable>) =>
        AccountCommand.SendSignInLink.make({ commandId: resendId, email: "sam@example.com" }).effect.pipe(
          withContext(
            handling({
              sendMagicLink: (input) =>
                Effect.sync(() => sent.push([input.email, input.callbackURL])).pipe(Effect.andThen(outcome)),
            }),
          ),
        );

      const succeeded = yield* sending(Effect.void);
      const failed = yield* sending(AuthenticationUnavailable.make({}));

      expect({ succeeded, failed, sent }).toStrictEqual({
        succeeded: Message.SucceededSendSignInLink({ commandId: resendId }),
        failed: Message.FailedSendSignInLink({ commandId: resendId }),
        sent: [
          ["sam@example.com", "/account"],
          ["sam@example.com", "/account"],
        ],
      });
    }),
);

it.effect("signing out after a deletion reports whether this device was signed out", () =>
  Effect.gen(function* () {
    const signingOut = (signOut: Effect.Effect<void, AuthenticationUnavailable>) =>
      AccountCommand.SignOutAfterDeletion.make().effect.pipe(withContext(handling({ signOut })));

    const signedOut = yield* signingOut(Effect.void);
    const failed = yield* signingOut(AuthenticationUnavailable.make({}));

    expect({ signedOut, failed }).toStrictEqual({
      signedOut: Message.SucceededSignOutAfterDeletion(),
      failed: Message.FailedSignOutAfterDeletion(),
    });
  }),
);

it.effect("a sent link may be sent again only after 30 seconds", () =>
  Effect.gen(function* () {
    const waiting = yield* AccountCommand.WaitBeforeSendingLinkAgain.make({ commandId: resendId }).effect.pipe(
      withContext(handling({})),
      Effect.forkChild,
    );

    yield* TestClock.adjust("29 seconds");
    const early = waiting.pollUnsafe();
    yield* TestClock.adjust("1 second");
    const waited = yield* Fiber.join(waiting);

    expect({ early, waited }).toStrictEqual({
      early: undefined,
      waited: Message.CompletedWaitBeforeSendingLinkAgain({ commandId: resendId }),
    });
  }),
);
