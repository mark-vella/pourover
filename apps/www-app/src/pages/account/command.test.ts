import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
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

import * as MessageLog from "@effect/ui/MessageLog";
import { describe, expect, it } from "@effect/vitest";

import { AuthenticationUnavailable } from "@pourover/api/Me";
import { ReauthenticationRequired } from "@pourover/onboarding/Client/ReauthenticationRequired.rejection";
import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { OnboardingForbidden } from "@pourover/onboarding/OnboardingForbidden.rejection";
import { Unauthorized } from "@pourover/onboarding/Session.middleware";
import { UserId } from "@pourover/onboarding/UserId";

import { redactPassword } from "../../domain/Password.ts";
import {
  AuthSession,
  type AuthSessionService,
  EmailNotVerified,
  InvalidCredentials,
  NoPassword,
  PasswordRejected,
  SessionEnded,
  TooManyRequests,
  WrongPassword,
} from "../../service/AuthSession.ts";
import { type DeletionFailure, Onboarding, OnboardingUnavailable } from "../../service/Onboarding.ts";
import {
  ChangePassword,
  DeleteAccount,
  LoadSignedInEmail,
  SendSignInLink,
  SignInAgain,
  SignOutAfterDeletion,
  WaitBeforeSendingLinkAgain,
} from "./command.ts";
import { AccountPageMessage as Message } from "./message.ts";
import { PasswordChangeProblem, PasswordProblem, Problem } from "./model.ts";

const EffectsLayer = Layer.mergeAll(
  LoadSignedInEmail.layer,
  DeleteAccount.layer,
  SignInAgain.layer,
  SendSignInLink.layer,
  WaitBeforeSendingLinkAgain.layer,
  SignOutAfterDeletion.layer,
  ChangePassword.layer,
);

const userId = UserId.make("u-sam");

const resendId = ClientCommandId.make("u-sam:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");

const ownFreshId = /^u-sam:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const unused = Effect.die("not used by this test");

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

type Sent = { readonly target: UserId; readonly commandId: string };

type Handled = Readonly<{
  deleteAccount?: (target: UserId, commandId: ClientCommandId) => Effect.Effect<void, DeletionFailure>;
  signIn?: AuthSessionService["signIn"];
  sendMagicLink?: AuthSessionService["sendMagicLink"];
  signOut?: Effect.Effect<void, AuthenticationUnavailable>;
  signedInEmail?: Effect.Effect<Option.Option<string>, AuthenticationUnavailable>;
  changePassword?: AuthSessionService["changePassword"];
}>;

const handling = ({
  deleteAccount = () => unused,
  signIn = () => unused,
  sendMagicLink = () => unused,
  signOut = unused,
  signedInEmail = unused,
  changePassword = () => unused,
}: Handled) =>
  EffectsLayer.pipe(
    Layer.provide(
      Layer.succeed(Onboarding, {
        start: () => unused,
        saveProfile: () => unused,
        acceptTerms: () => unused,
        submit: () => unused,
        stopReminders: () => unused,
        deleteAccount: ({ userId: target, commandId }) =>
          deleteAccount(target, commandId).pipe(Effect.as({ state: "not-started", next: [] } as const)),
      }),
    ),
    Layer.provide(
      Layer.succeed(AuthSession, {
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

const withContext =
  <ROut>(layer: Layer.Layer<ROut>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(Layer.build(layer), (context) => Effect.provideContext(effect, context));

const recording = (sent: globalThis.Array<Sent>) =>
  handling({ deleteAccount: (target, commandId) => Effect.sync(() => sent.push({ target, commandId })) });

describe("account commands", () => {
  it.effect("a first deletion goes out for the user's own workflow under a fresh id of the user's own", () =>
    Effect.gen(function* () {
      const sent: globalThis.Array<Sent> = [];

      const results = yield* Effect.forEach(
        [1, 2],
        () => DeleteAccount.make({ userId, resend: Option.none() }).effect,
        {
          concurrency: 1,
        },
      ).pipe(withContext(recording(sent)));

      const [first, second] = Array.map(sent, ({ commandId }) => commandId);

      expect({
        results,
        targets: Array.map(sent, ({ target }) => target),
        ownFresh: Array.map(sent, ({ commandId }) => ownFreshId.test(commandId)),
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

      const result = yield* DeleteAccount.make({ userId, resend: Option.some(resendId) }).effect.pipe(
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
      const failingWith = (error: DeletionFailure) =>
        DeleteAccount.make({ userId, resend: Option.some(resendId) }).effect.pipe(
          withContext(handling({ deleteAccount: () => Effect.fail(error) })),
        );

      const lost = yield* failingWith(OnboardingUnavailable.make({}));
      const forbidden = yield* failingWith(OnboardingForbidden.make({}));
      const signedOut = yield* failingWith(Unauthorized.make({}));
      const stale = yield* failingWith(ReauthenticationRequired.make({}));

      expect({ lost, forbidden, signedOut, stale }).toStrictEqual({
        lost: Message.FailedDeleteAccount({ problem: Problem.Unavailable(), commandId: resendId }),
        forbidden: Message.FailedDeleteAccount({ problem: Problem.Forbidden(), commandId: resendId }),
        signedOut: Message.FailedDeleteAccount({ problem: Problem.SignedOut(), commandId: resendId }),
        stale: Message.FailedDeleteAccount({ problem: Problem.ReauthenticationRequired(), commandId: resendId }),
      });
    }),
  );

  it.effect("reading who is signed in reports the email, no session, or a failed read", () =>
    Effect.gen(function* () {
      const reading = (signedInEmail: Effect.Effect<Option.Option<string>, AuthenticationUnavailable>) =>
        LoadSignedInEmail.make().effect.pipe(withContext(handling({ signedInEmail })));

      const signedIn = yield* reading(Effect.succeedSome("sam@example.com"));
      const signedOut = yield* reading(Effect.succeedNone);
      const failed = yield* reading(AuthenticationUnavailable.make({}).pipe(Effect.fail));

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

      const result = yield* SignInAgain.make({
        commandId: resendId,
        email: "sam@example.com",
        password: redactPassword("correct horse"),
      }).effect.pipe(
        withContext(
          handling({
            signIn: ({ credentials: { email, password }, callbackURL }) =>
              Effect.sync(() => sent.push({ email, password: Redacted.value(password), callbackURL })).pipe(
                Effect.as({ userId, role: "client", status: "created" } as const),
              ),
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
      const failingWith = (error: InvalidCredentials | EmailNotVerified | AuthenticationUnavailable) =>
        SignInAgain.make({
          commandId: resendId,
          email: "sam@example.com",
          password: redactPassword("wrong horse"),
        }).effect.pipe(withContext(handling({ signIn: () => Effect.fail(error) })));

      const wrong = yield* failingWith(InvalidCredentials.make({}));
      const unverified = yield* failingWith(EmailNotVerified.make({}));
      const unavailable = yield* failingWith(AuthenticationUnavailable.make({}));

      expect({ wrong, unverified, unavailable }).toStrictEqual({
        wrong: Message.FailedSignInAgain({ commandId: resendId, problem: PasswordProblem.Wrong() }),
        unverified: Message.FailedSignInAgain({ commandId: resendId, problem: PasswordProblem.Unverified() }),
        unavailable: Message.FailedSignInAgain({ commandId: resendId, problem: PasswordProblem.Unchecked() }),
      });
    }),
  );

  it.effect("a password change reports each refusal as its own problem", () =>
    Effect.gen(function* () {
      const changing = ChangePassword.make({
        currentPassword: redactPassword("correct horse"),
        newPassword: redactPassword("staple tram ladder"),
      });

      const changed = yield* changing.effect.pipe(withContext(handling({ changePassword: () => Effect.void })));

      const refused = yield* Effect.forEach(
        [
          WrongPassword.make({}),
          NoPassword.make({}),
          PasswordRejected.make({}),
          TooManyRequests.make({}),
          SessionEnded.make({}),
          AuthenticationUnavailable.make({}),
        ],
        (error) => changing.effect.pipe(withContext(handling({ changePassword: () => Effect.fail(error) }))),
        { concurrency: 1 },
      );

      expect({ changed, refused }).toStrictEqual({
        changed: Message.SucceededChangePassword(),
        refused: [
          Message.FailedChangePassword({ problem: PasswordChangeProblem.Wrong() }),
          Message.FailedChangePassword({ problem: PasswordChangeProblem.NoPassword() }),
          Message.FailedChangePassword({ problem: PasswordChangeProblem.Rejected() }),
          Message.FailedChangePassword({ problem: PasswordChangeProblem.TooManyRequests() }),
          Message.FailedChangePassword({ problem: PasswordChangeProblem.SignedOut() }),
          Message.FailedChangePassword({ problem: PasswordChangeProblem.Unavailable() }),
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

      const changing = ChangePassword.make({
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
          ChangePassword.layer.pipe(
            Layer.provide(AuthSession.layerAt(app)),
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
      // path and mode, not its args (`@effect/ui/src/internal/commandRun.ts:207-216`).
      const encoded = MessageLog.encodeCommand(changing);
      const logged = { name: encoded.name, args: encoded.args };
      const recorded = yield* encodeJson([exported, logged]);

      expect({
        result,
        bodies,
        spanNames: Array.map(exported, ({ name }) => name),
        logged,
        recordsMarker: String.includes(marker)(recorded),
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
          SendSignInLink.make({ commandId: resendId, email: "sam@example.com" }).effect.pipe(
            withContext(
              handling({
                sendMagicLink: ({ email, callbackURL }) =>
                  Effect.sync(() => sent.push([email, callbackURL])).pipe(Effect.andThen(outcome)),
              }),
            ),
          );

        const succeeded = yield* sending(Effect.void);
        const failed = yield* sending(AuthenticationUnavailable.make({}).pipe(Effect.fail));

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
        SignOutAfterDeletion.make().effect.pipe(withContext(handling({ signOut })));

      const signedOut = yield* signingOut(Effect.void);
      const failed = yield* signingOut(AuthenticationUnavailable.make({}).pipe(Effect.fail));

      expect({ signedOut, failed }).toStrictEqual({
        signedOut: Message.SucceededSignOutAfterDeletion(),
        failed: Message.FailedSignOutAfterDeletion(),
      });
    }),
  );

  it.effect("a sent link may be sent again only after 30 seconds", () =>
    Effect.gen(function* () {
      const waiting = yield* WaitBeforeSendingLinkAgain.make({ commandId: resendId }).effect.pipe(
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
});
