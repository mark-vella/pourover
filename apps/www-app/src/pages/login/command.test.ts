import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as OtlpResource from "effect/observability/OtlpResource";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as Tracer from "effect/Tracer";

import * as MessageLog from "@effect/ui/MessageLog";
import { describe, expect, it } from "@effect/vitest";

import { redactPassword } from "../../domain/Password.ts";
import { redactResetToken } from "../../domain/ResetToken.ts";
import {
  AuthSession,
  type AuthSessionService,
  AuthenticationUnavailable,
  EmailNotVerified,
  InvalidCredentials,
  PasswordRejected,
  ResetLinkInvalid,
  SignUpRejected,
  TooManyRequests,
} from "../../service/AuthSession.ts";
import { RequestPasswordReset, ResetPassword, SendMagicLink, SignIn, SignUp } from "./command.ts";
import { LoginPageMessage } from "./message.ts";
import { AuthProblem } from "./model.ts";

const EffectsLayer = Layer.mergeAll(
  SignIn.layer,
  SignUp.layer,
  SendMagicLink.layer,
  RequestPasswordReset.layer,
  ResetPassword.layer,
);

const sam = { userId: "u-sam", role: "client", status: "created" } as const;

const unused = Effect.die("not used by this test");

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const authSessionLayer = (overrides: Partial<AuthSessionService>) =>
  EffectsLayer.pipe(
    Layer.provide(
      Layer.succeed(AuthSession, {
        current: unused,
        signIn: () => unused,
        signUp: () => unused,
        sendMagicLink: () => unused,
        signOut: unused,
        signedInEmail: unused,
        requestPasswordReset: () => unused,
        resetPassword: () => unused,
        changePassword: () => unused,
        ...overrides,
      }),
    ),
  );

const withContext =
  <ROut>(layer: Layer.Layer<ROut>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(Layer.build(layer), (context) => Effect.provideContext(effect, context));

const credentials = { email: "sam@example.com", password: redactPassword("correct horse"), stopReminders: false };

describe("login commands", () => {
  it.effect("SignIn reports the actor the service signed in", () =>
    SignIn.make(credentials).effect.pipe(
      withContext(authSessionLayer({ signIn: () => Effect.succeed(sam) })),
      Effect.map((result) => expect(result).toStrictEqual(LoginPageMessage.SucceededSignIn({ actor: sam }))),
    ),
  );

  it.effect("SignIn turns each typed failure into its problem", () =>
    Effect.gen(function* () {
      const failWith = (error: InvalidCredentials | EmailNotVerified | AuthenticationUnavailable) =>
        SignIn.make(credentials).effect.pipe(withContext(authSessionLayer({ signIn: () => Effect.fail(error) })));

      const invalid = yield* failWith(InvalidCredentials.make({}));
      const unverified = yield* failWith(EmailNotVerified.make({}));
      const unavailable = yield* failWith(AuthenticationUnavailable.make({}));

      expect([invalid, unverified, unavailable]).toStrictEqual([
        LoginPageMessage.FailedSignIn({ problem: AuthProblem.InvalidCredentials() }),
        LoginPageMessage.FailedSignIn({ problem: AuthProblem.EmailNotVerified() }),
        LoginPageMessage.FailedSignIn({ problem: AuthProblem.Unavailable() }),
      ]);
    }),
  );

  it.effect("SignUp verifies onto the onboarding page and reports where the mail went, or why it was refused", () =>
    Effect.gen(function* () {
      const registration = { name: "Sam", ...credentials };
      const callbacks: globalThis.Array<string> = [];

      const sent = yield* SignUp.make(registration).effect.pipe(
        withContext(
          authSessionLayer({
            signUp: ({ callbackURL }) => Effect.sync(() => void callbacks.push(callbackURL)),
          }),
        ),
      );

      const rejected = yield* SignUp.make(registration).effect.pipe(
        withContext(authSessionLayer({ signUp: () => Effect.fail(SignUpRejected.make({})) })),
      );

      expect({ results: [sent, rejected], callbacks }).toStrictEqual({
        results: [
          LoginPageMessage.SucceededSignUp({ email: "sam@example.com" }),
          LoginPageMessage.FailedSignUp({ problem: AuthProblem.SignUpRejected() }),
        ],
        callbacks: ["/onboarding"],
      });
    }),
  );

  it.effect("SendMagicLink lands the link on the onboarding page, keeping a reminder stop", () =>
    Effect.gen(function* () {
      const callbacks: globalThis.Array<string> = [];

      const layer = authSessionLayer({
        sendMagicLink: ({ callbackURL }) => Effect.sync(() => void callbacks.push(callbackURL)),
      });

      const plain = yield* SendMagicLink.make({ email: "sam@example.com", stopReminders: false }).effect.pipe(
        withContext(layer),
      );

      const stopping = yield* SendMagicLink.make({ email: "sam@example.com", stopReminders: true }).effect.pipe(
        withContext(layer),
      );

      expect({ results: [plain, stopping], callbacks }).toStrictEqual({
        results: [
          LoginPageMessage.SucceededSendMagicLink({ email: "sam@example.com" }),
          LoginPageMessage.SucceededSendMagicLink({ email: "sam@example.com" }),
        ],
        callbacks: ["/onboarding", "/onboarding?stop-reminders="],
      });
    }),
  );

  it.effect(
    "an unverified sign-in from the stop link asks Better Auth to land the mail it sends again on the stop",
    () =>
      Effect.gen(function* () {
        const app = "https://app.test";
        const bodies: globalThis.Array<string> = [];

        const unverified = HttpClient.make((request) =>
          Effect.gen(function* () {
            if (Predicate.isTagged(request.body, "Uint8Array")) {
              bodies.push(new TextDecoder().decode(request.body.body));
            }

            const answer = yield* encodeJson({ code: "EMAIL_NOT_VERIFIED" });

            return HttpClientResponse.fromWeb(
              request,
              new Response(answer, {
                status: 403,
                headers: { "content-type": "application/json" },
              }),
            );
          }).pipe(Effect.orDie),
        );

        const result = yield* SignIn.make({ ...credentials, stopReminders: true }).effect.pipe(
          withContext(
            EffectsLayer.pipe(
              Layer.provide(AuthSession.layerAt(app)),
              Layer.provide(Layer.succeed(HttpClient.HttpClient, unverified)),
            ),
          ),
        );

        expect({ result, bodies }).toStrictEqual({
          result: LoginPageMessage.FailedSignIn({ problem: AuthProblem.EmailNotVerified() }),
          bodies: [
            `{"email":"sam@example.com","password":"correct horse","callbackURL":"/onboarding?stop-reminders="}`,
          ],
        });
      }),
  );

  it.effect("SignIn and SignUp put the password in the auth request body and nowhere a span or devtools records", () =>
    Effect.gen(function* () {
      const marker = "marker-c2-password";
      const app = "https://app.test";
      const spans: globalThis.Array<Tracer.NativeSpan> = [];
      const bodies: globalThis.Array<string> = [];

      const tracer = Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);

          return span;
        },
      });

      const http = HttpClient.make((request) =>
        Effect.gen(function* () {
          if (Predicate.isTagged(request.body, "Uint8Array")) {
            bodies.push(new TextDecoder().decode(request.body.body));
          }

          const answer = request.url === `${app}/api/me` ? sam : {};
          const encoded = yield* encodeJson(answer);

          return HttpClientResponse.fromWeb(
            request,
            new Response(encoded, { status: 200, headers: { "content-type": "application/json" } }),
          );
        }).pipe(Effect.orDie),
      );

      const commandsOverAuthSession = EffectsLayer.pipe(
        Layer.provide(AuthSession.layerAt(app)),
        Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
      );

      const signIn = SignIn.make({ email: "sam@example.com", password: redactPassword(marker), stopReminders: false });

      const signUp = SignUp.make({
        name: "Sam",
        email: "sam@example.com",
        password: redactPassword(marker),
        stopReminders: false,
      });

      const signedIn = yield* signIn.effect.pipe(
        withContext(commandsOverAuthSession),
        Effect.provideService(Tracer.Tracer, tracer),
      );

      const signedUp = yield* signUp.effect.pipe(
        withContext(commandsOverAuthSession),
        Effect.provideService(Tracer.Tracer, tracer),
      );

      const exported = Array.map(spans, (span) => ({
        name: span.name,
        attributes: OtlpResource.entriesToAttributes(span.attributes),
        events: Array.map(span.events, ([name, , attributes]) => [name, attributes]),
      }));

      // What the message log, and so DevTools, records of each Command. Effect UI's own span of a run records its
      // path and mode, not its args (`@effect/ui/src/internal/commandRun.ts:207-216`).
      const logged = Array.map(
        [MessageLog.encodeCommand(signIn), MessageLog.encodeCommand(signUp)],
        ({ name, args }) => ({
          name,
          args,
        }),
      );

      const recorded = yield* encodeJson([exported, logged]);

      expect({
        results: [signedIn, signedUp],
        bodies,
        spanNames: Array.map(exported, ({ name }) => name),
        logged,
        recordsMarker: String.includes(marker)(recorded),
      }).toStrictEqual({
        results: [
          LoginPageMessage.SucceededSignIn({ actor: sam }),
          LoginPageMessage.SucceededSignUp({ email: "sam@example.com" }),
        ],
        bodies: [
          `{"email":"sam@example.com","password":"${marker}","callbackURL":"/onboarding"}`,
          `{"name":"Sam","email":"sam@example.com","password":"${marker}","callbackURL":"/onboarding"}`,
        ],
        spanNames: ["AuthSession.signIn", "POST", "GET /api/me", "AuthSession.signUp", "POST"],
        logged: [
          {
            name: "@pourover/www-app/pages/login/command/SignIn",
            args: { email: "sam@example.com", password: { "~redacted": true }, stopReminders: false },
          },
          {
            name: "@pourover/www-app/pages/login/command/SignUp",
            args: { name: "Sam", email: "sam@example.com", password: { "~redacted": true }, stopReminders: false },
          },
        ],
        recordsMarker: false,
      });
    }),
  );

  it.effect("RequestPasswordReset reports where the link went, or a refusal as its own problem", () =>
    Effect.gen(function* () {
      const requesting = RequestPasswordReset.make({ email: "sam@example.com" });

      const sent = yield* requesting.effect.pipe(
        withContext(authSessionLayer({ requestPasswordReset: () => Effect.void })),
      );

      const refused = yield* Effect.forEach(
        [TooManyRequests.make({}), AuthenticationUnavailable.make({})],
        (error) =>
          requesting.effect.pipe(withContext(authSessionLayer({ requestPasswordReset: () => Effect.fail(error) }))),
        { concurrency: 1 },
      );

      expect({ sent, refused }).toStrictEqual({
        sent: LoginPageMessage.SucceededRequestPasswordReset({ email: "sam@example.com" }),
        refused: [
          LoginPageMessage.FailedRequestPasswordReset({ problem: AuthProblem.TooManyRequests() }),
          LoginPageMessage.FailedRequestPasswordReset({ problem: AuthProblem.Unavailable() }),
        ],
      });
    }),
  );

  it.effect("ResetPassword reports a reset, or each refusal as its own problem", () =>
    Effect.gen(function* () {
      const resetting = ResetPassword.make({
        token: redactResetToken("t0ken"),
        newPassword: redactPassword("a new one"),
      });

      const reset = yield* resetting.effect.pipe(withContext(authSessionLayer({ resetPassword: () => Effect.void })));

      const refused = yield* Effect.forEach(
        [
          ResetLinkInvalid.make({}),
          PasswordRejected.make({}),
          TooManyRequests.make({}),
          AuthenticationUnavailable.make({}),
        ],
        (error) => resetting.effect.pipe(withContext(authSessionLayer({ resetPassword: () => Effect.fail(error) }))),
        { concurrency: 1 },
      );

      expect({ reset, refused }).toStrictEqual({
        reset: LoginPageMessage.SucceededResetPassword(),
        refused: [
          LoginPageMessage.FailedResetPassword({ problem: AuthProblem.ResetLinkInvalid() }),
          LoginPageMessage.FailedResetPassword({ problem: AuthProblem.PasswordRejected() }),
          LoginPageMessage.FailedResetPassword({ problem: AuthProblem.TooManyRequests() }),
          LoginPageMessage.FailedResetPassword({ problem: AuthProblem.Unavailable() }),
        ],
      });
    }),
  );

  it.effect("ResetPassword puts the token and the password in the request body only, never in a span or the URL", () =>
    Effect.gen(function* () {
      const marker = "markerS2ResetToken";
      const app = "https://app.test";
      const spans: globalThis.Array<Tracer.NativeSpan> = [];
      const sent: globalThis.Array<string> = [];

      const tracer = Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);

          return span;
        },
      });

      const http = HttpClient.make((request) =>
        Effect.gen(function* () {
          const body = Predicate.isTagged(request.body, "Uint8Array")
            ? new TextDecoder().decode(request.body.body)
            : "";

          sent.push(`${request.method} ${request.url} ${body}`);
          const encoded = yield* encodeJson({ status: true });

          return HttpClientResponse.fromWeb(
            request,
            new Response(encoded, { status: 200, headers: { "content-type": "application/json" } }),
          );
        }).pipe(Effect.orDie),
      );

      const resetting = ResetPassword.make({
        token: redactResetToken(marker),
        newPassword: redactPassword(`${marker}-password`),
      });

      const result = yield* resetting.effect.pipe(
        withContext(
          EffectsLayer.pipe(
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

      const encoded = MessageLog.encodeCommand(resetting);
      const logged = { name: encoded.name, args: encoded.args };
      const recorded = yield* encodeJson([exported, logged]);

      expect({
        result,
        sent,
        spanNames: Array.map(exported, ({ name }) => name),
        logged,
        recordsMarker: String.includes(marker)(recorded),
      }).toStrictEqual({
        result: LoginPageMessage.SucceededResetPassword(),
        sent: [`POST ${app}/api/auth/reset-password {"token":"${marker}","newPassword":"${marker}-password"}`],
        spanNames: ["AuthSession.resetPassword", "POST"],
        logged: {
          name: "@pourover/www-app/pages/login/command/ResetPassword",
          args: { token: { "~redacted": true }, newPassword: { "~redacted": true } },
        },
        recordsMarker: false,
      });
    }),
  );
});
