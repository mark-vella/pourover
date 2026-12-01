import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as HttpApiError from "effect/http-api/HttpApiError";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as TestClock from "effect/testing/TestClock";

import { describe, expect, it } from "@effect/vitest";

import {
  AuthSession,
  AuthenticationUnavailable,
  type EmailNotVerified,
  type InvalidCredentials,
  type SignUpRejected,
} from "./AuthSession.ts";

type Answer = { readonly status: number; readonly body: unknown };

type Sent = {
  readonly method: string;
  readonly url: string;
  readonly body: Option.Option<Readonly<Record<string, string>>>;
};

const APP = "https://app.test";

const sam = { userId: "u-sam", role: "client", status: "created" } as const;

const encodeError = <A, I>(schema: Schema.Codec<A, I>, error: A) =>
  Schema.encodeEffect(Schema.toCodecJson(schema))(error);

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const decodeBody = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)));

const bodyOf = ({ body }: HttpClientRequest.HttpClientRequest) =>
  Predicate.isTagged(body, "Uint8Array") ? decodeBody(new TextDecoder().decode(body.body)) : Option.none();

const authSessionOver = (http: HttpClient.HttpClient) =>
  Layer.build(AuthSession.layerAt(APP).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, http)))).pipe(
    Effect.map((context) => Context.get(context, AuthSession)),
  );

const serve = Effect.fnUntraced(function* (answers: Record<string, Answer>) {
  const sent = yield* Ref.make<ReadonlyArray<Sent>>([]);

  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      yield* Ref.update(sent, (all) => [
        ...all,
        { method: request.method, url: String.replace(APP, "")(request.url), body: bodyOf(request) },
      ]);

      const answer = answers[`${request.method} ${String.replace(APP, "")(request.url)}`] ?? {
        status: 404,
        body: null,
      };

      const body = yield* encodeJson(answer.body).pipe(Effect.orDie);

      return HttpClientResponse.fromWeb(
        request,
        new Response(body, {
          status: answer.status,
          headers: { "content-type": "application/json" },
        }),
      );
    }),
  );

  const authSession = yield* authSessionOver(http);

  return { authSession, sent: Ref.get(sent) };
});

const unreachable = authSessionOver(
  HttpClient.make((request) =>
    Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request }) })),
  ),
);

describe("AuthSession", () => {
  it.effect("reads the signed-in actor from GET /api/me, and no session as None", () =>
    Effect.gen(function* () {
      const signedIn = yield* serve({ "GET /api/me": { status: 200, body: sam } });

      const unauthorized = yield* encodeError(HttpApiError.Unauthorized, HttpApiError.Unauthorized.make({}));

      const signedOut = yield* serve({ "GET /api/me": { status: 401, body: unauthorized } });

      const withSession = yield* signedIn.authSession.current;
      const withoutSession = yield* signedOut.authSession.current;

      expect({ withSession, withoutSession }).toStrictEqual({
        withSession: Option.some(sam),
        withoutSession: Option.none(),
      });
    }),
  );

  it.effect("reads when the actor's session signed in, as the gateway encodes it on GET /api/me", () =>
    Effect.gen(function* () {
      const signedIn = yield* serve({
        "GET /api/me": { status: 200, body: { ...sam, sessionStartedAt: "2026-11-10T09:00:00.000Z" } },
      });

      const actor = yield* signedIn.authSession.current;

      expect(actor).toStrictEqual(
        Option.some({ ...sam, sessionStartedAt: DateTime.makeUnsafe("2026-11-10T09:00:00Z") }),
      );
    }),
  );

  it.effect("reads the signed-in email from Better Auth's session without refreshing it, and no session as None", () =>
    Effect.gen(function* () {
      const path = "GET /api/auth/get-session?disableRefresh=true";

      const signedIn = yield* serve({
        [path]: { status: 200, body: { session: { id: "s-1" }, user: { id: "u-sam", email: "sam@example.com" } } },
      });

      const signedOut = yield* serve({ [path]: { status: 200, body: null } });
      const failing = yield* serve({ [path]: { status: 500, body: null } });
      const malformed = yield* serve({ [path]: { status: 200, body: { session: { id: "s-1" }, user: {} } } });

      const withSession = yield* signedIn.authSession.signedInEmail;
      const withoutSession = yield* signedOut.authSession.signedInEmail;
      const error = yield* Effect.flip(failing.authSession.signedInEmail);
      const undecodable = yield* Effect.flip(malformed.authSession.signedInEmail);

      expect({ withSession, withoutSession, error, undecodable }).toStrictEqual({
        withSession: Option.some("sam@example.com"),
        withoutSession: Option.none(),
        error: AuthenticationUnavailable.make({}),
        undecodable: AuthenticationUnavailable.make({}),
      });
    }),
  );

  it.effect("fails with AuthenticationUnavailable when the gateway answers 503", () =>
    Effect.gen(function* () {
      const unavailable = yield* encodeError(AuthenticationUnavailable, AuthenticationUnavailable.make({}));

      const { authSession } = yield* serve({ "GET /api/me": { status: 503, body: unavailable } });

      const error = yield* authSession.current.pipe(Effect.flip);

      expect(error._tag).toBe("AuthenticationUnavailable");
    }),
  );

  it.effect(
    "signs in through Better Auth's email endpoint with its callback, then returns the actor the gateway reports",
    () =>
      Effect.gen(function* () {
        const { authSession, sent } = yield* serve({
          "POST /api/auth/sign-in/email": { status: 200, body: { token: "t", user: {} } },
          "GET /api/me": { status: 200, body: sam },
        });

        const actor = yield* authSession.signIn({
          credentials: { email: "sam@example.com", password: Redacted.make("correct horse") },
          callbackURL: "/onboarding?stop-reminders=",
        });

        const requests = yield* sent;

        expect({ actor, requests }).toStrictEqual({
          actor: sam,
          requests: [
            {
              method: "POST",
              url: "/api/auth/sign-in/email",
              body: Option.some({
                email: "sam@example.com",
                password: "correct horse",
                callbackURL: "/onboarding?stop-reminders=",
              }),
            },
            { method: "GET", url: "/api/me", body: Option.none() },
          ],
        });
      }),
  );

  it.effect("maps Better Auth's sign-in refusals to typed failures", () =>
    Effect.gen(function* () {
      const signInWith = (answer: Answer) =>
        Effect.flatMap(serve({ "POST /api/auth/sign-in/email": answer }), ({ authSession }) =>
          authSession.signIn({
            credentials: { email: "sam@example.com", password: Redacted.make("x") },
            callbackURL: "/onboarding",
          }),
        ).pipe(
          Effect.flip,
          Effect.map((error) => error._tag),
        );

      const wrongPassword = yield* signInWith({ status: 401, body: { code: "INVALID_EMAIL_OR_PASSWORD" } });
      const unverified = yield* signInWith({ status: 403, body: { code: "EMAIL_NOT_VERIFIED" } });
      const rateLimited = yield* signInWith({ status: 429, body: { message: "Too many requests" } });

      expect({ wrongPassword, unverified, rateLimited }).toStrictEqual({
        wrongPassword: "InvalidCredentials",
        unverified: "EmailNotVerified",
        rateLimited: "AuthenticationUnavailable",
      });
    }),
  );

  it.effect("signs up with a callback to onboarding, and maps a 400 to SignUpRejected", () =>
    Effect.gen(function* () {
      const accepted = yield* serve({
        "POST /api/auth/sign-up/email": { status: 200, body: { token: null, user: {} } },
      });

      const rejected = yield* serve({
        "POST /api/auth/sign-up/email": { status: 400, body: { code: "PASSWORD_TOO_SHORT" } },
      });

      const registration = { name: "Sam", email: "sam@example.com", password: Redacted.make("correct horse") };

      yield* accepted.authSession.signUp({ registration, callbackURL: "/onboarding" });
      const requests = yield* accepted.sent;
      const error = yield* rejected.authSession.signUp({ registration, callbackURL: "/onboarding" }).pipe(Effect.flip);

      expect({ requests, error: error._tag }).toStrictEqual({
        requests: [
          {
            method: "POST",
            url: "/api/auth/sign-up/email",
            body: Option.some({
              name: "Sam",
              email: "sam@example.com",
              password: "correct horse",
              callbackURL: "/onboarding",
            }),
          },
        ],
        error: "SignUpRejected",
      });
    }),
  );

  it.effect("asks for a magic link that lands on the given callback", () =>
    Effect.gen(function* () {
      const { authSession, sent } = yield* serve({
        "POST /api/auth/sign-in/magic-link": { status: 200, body: { status: true } },
      });

      yield* authSession.sendMagicLink({ email: "sam@example.com", callbackURL: "/onboarding" });
      const requests = yield* sent;

      expect(requests).toStrictEqual([
        {
          method: "POST",
          url: "/api/auth/sign-in/magic-link",
          body: Option.some({ email: "sam@example.com", callbackURL: "/onboarding" }),
        },
      ]);
    }),
  );

  it.effect(
    "signs out through Better Auth, and reports a refused or unreachable sign-out as AuthenticationUnavailable",
    () =>
      Effect.gen(function* () {
        const accepted = yield* serve({ "POST /api/auth/sign-out": { status: 200, body: { success: true } } });
        const refused = yield* serve({ "POST /api/auth/sign-out": { status: 503, body: null } });
        const offline = yield* unreachable;

        yield* accepted.authSession.signOut;
        const requests = yield* accepted.sent;
        const refusedError = yield* refused.authSession.signOut.pipe(Effect.flip);
        const offlineError = yield* offline.signOut.pipe(Effect.flip);

        expect({ requests, refused: refusedError._tag, offline: offlineError._tag }).toStrictEqual({
          requests: [{ method: "POST", url: "/api/auth/sign-out", body: Option.some({}) }],
          refused: "AuthenticationUnavailable",
          offline: "AuthenticationUnavailable",
        });
      }),
  );

  it.effect("fails every call the gateway never answers with AuthenticationUnavailable after 20 seconds", () =>
    Effect.gen(function* () {
      const arrived = yield* Queue.unbounded<string>();

      const authSession = yield* authSessionOver(
        HttpClient.make((request) =>
          Queue.offer(arrived, `${request.method} ${String.replace(APP, "")(request.url)}`).pipe(
            Effect.andThen(Effect.never),
          ),
        ),
      );

      const credentials = { email: "sam@example.com", password: Redacted.make("x") };

      const tagOf = <A, E extends InvalidCredentials | EmailNotVerified | SignUpRejected | AuthenticationUnavailable>(
        call: Effect.Effect<A, E>,
      ) => Effect.flip(call).pipe(Effect.map((error) => error._tag));

      const calls = yield* Effect.forkChild(
        Effect.all(
          [
            tagOf(authSession.current),
            tagOf(authSession.signIn({ credentials, callbackURL: "/onboarding" })),
            tagOf(authSession.signUp({ registration: { ...credentials, name: "Sam" }, callbackURL: "/onboarding" })),
            tagOf(authSession.sendMagicLink({ email: "sam@example.com", callbackURL: "/onboarding" })),
            tagOf(authSession.signOut),
            tagOf(authSession.signedInEmail),
          ],
          { concurrency: "unbounded" },
        ),
      );

      const requests = yield* Queue.takeN(arrived, 6);

      yield* TestClock.adjust("19999 millis");
      const before = calls.pollUnsafe();

      yield* TestClock.adjust("1 millis");
      const errors = yield* Fiber.join(calls);

      expect({ requests: [...requests].sort(), before, errors }).toStrictEqual({
        requests: [
          "GET /api/auth/get-session?disableRefresh=true",
          "GET /api/me",
          "POST /api/auth/sign-in/email",
          "POST /api/auth/sign-in/magic-link",
          "POST /api/auth/sign-out",
          "POST /api/auth/sign-up/email",
        ],
        before: undefined,
        errors: [
          "AuthenticationUnavailable",
          "AuthenticationUnavailable",
          "AuthenticationUnavailable",
          "AuthenticationUnavailable",
          "AuthenticationUnavailable",
          "AuthenticationUnavailable",
        ],
      });
    }),
  );

  it.effect("fails a sign-in whose refusal body stalls with AuthenticationUnavailable after 20 seconds", () =>
    Effect.gen(function* () {
      const answered = yield* Deferred.make<void>();

      const authSession = yield* authSessionOver(
        HttpClient.make((request) =>
          Deferred.succeed(answered, undefined).pipe(
            Effect.as(
              HttpClientResponse.fromWeb(
                request,
                new Response(new ReadableStream(), {
                  status: 401,
                  headers: { "content-type": "application/json" },
                }),
              ),
            ),
          ),
        ),
      );

      const signIn = yield* Effect.forkChild(
        authSession.signIn({
          credentials: { email: "sam@example.com", password: Redacted.make("x") },
          callbackURL: "/onboarding",
        }),
      );

      yield* Deferred.await(answered);

      yield* TestClock.adjust("19999 millis");
      const before = signIn.pollUnsafe();

      yield* TestClock.adjust("1 millis");
      const error = yield* signIn.pipe(Fiber.join, Effect.flip);

      expect({ before, error: error._tag }).toStrictEqual({ before: undefined, error: "AuthenticationUnavailable" });
    }),
  );
});

/** Runs `effect` and returns the logfmt lines it wrote, without timestamps or fibers. */
const loggedBy = <A, E, R>(effect: Effect.Effect<A, E, R>) => {
  const lines: globalThis.Array<string> = [];

  const capture = Logger.map(Logger.formatLogFmt, (line) => {
    lines.push(String.replace(/fiber=#\d+ /, "")(String.replace(/timestamp=\S+ /, "")(line)));
  });

  return effect.pipe(
    Effect.exit,
    Effect.map((exit) => ({ exit, lines })),
    Effect.provideService(Logger.CurrentLoggers, new Set([capture])),
    Effect.provideService(References.MinimumLogLevel, "All"),
  );
};

describe("AuthSession password calls", () => {
  const newPassword = Redacted.make("a new password");

  it.effect("asks for a reset link with the address alone, and reads a 429 as TooManyRequests", () =>
    Effect.gen(function* () {
      const accepted = yield* serve({
        "POST /api/auth/request-password-reset": { status: 200, body: { status: true } },
      });

      yield* accepted.authSession.requestPasswordReset({ email: "sam@example.com" });

      const sent = yield* accepted.sent;

      const limited = yield* serve({
        "POST /api/auth/request-password-reset": { status: 429, body: { code: "TOO_MANY_REQUESTS" } },
      });

      const error = yield* Effect.flip(limited.authSession.requestPasswordReset({ email: "sam@example.com" }));

      expect({ sent, error: error._tag }).toStrictEqual({
        sent: [
          { method: "POST", url: "/api/auth/request-password-reset", body: Option.some({ email: "sam@example.com" }) },
        ],
        error: "TooManyRequests",
      });
    }),
  );

  it.effect("resets with the token, and reads a spent link, a deleted account and a short password", () =>
    Effect.gen(function* () {
      const resetWith = (answer: Answer) =>
        Effect.flatMap(serve({ "POST /api/auth/reset-password": answer }), ({ authSession, sent }) =>
          authSession.resetPassword({ token: Redacted.make("t0ken"), newPassword }).pipe(
            Effect.as("reset"),
            Effect.catch((error) => Effect.succeed(error._tag)),
            Effect.zipWith(sent, (outcome, requests) => ({ outcome, requests })),
          ),
        );

      const reset = yield* resetWith({ status: 200, body: { status: true } });
      const spent = yield* resetWith({ status: 400, body: { code: "INVALID_TOKEN" } });
      const deleted = yield* resetWith({ status: 400, body: { code: "USER_NOT_FOUND" } });
      const short = yield* resetWith({ status: 400, body: { code: "PASSWORD_TOO_SHORT" } });

      expect({
        reset,
        outcomes: [spent.outcome, deleted.outcome, short.outcome],
      }).toStrictEqual({
        reset: {
          outcome: "reset",
          requests: [
            {
              method: "POST",
              url: "/api/auth/reset-password",
              body: Option.some({ token: "t0ken", newPassword: "a new password" }),
            },
          ],
        },
        outcomes: ["ResetLinkInvalid", "ResetLinkInvalid", "PasswordRejected"],
      });
    }),
  );

  it.effect("changes the password, and reads a wrong one, a passwordless account and an ended session", () =>
    Effect.gen(function* () {
      const changeWith = (answer: Answer) =>
        Effect.flatMap(serve({ "POST /api/auth/change-password": answer }), ({ authSession }) =>
          authSession.changePassword({ currentPassword: Redacted.make("old one"), newPassword }).pipe(
            Effect.as("changed"),
            Effect.catch((error) => Effect.succeed(error._tag)),
          ),
        );

      const outcomes = yield* Effect.forEach(
        [
          { status: 200, body: { token: "t", user: {} } },
          { status: 400, body: { code: "INVALID_PASSWORD" } },
          { status: 400, body: { code: "CREDENTIAL_ACCOUNT_NOT_FOUND" } },
          { status: 401, body: { code: "UNAUTHORIZED" } },
          { status: 429, body: { code: "TOO_MANY_REQUESTS" } },
        ],
        changeWith,
        { concurrency: 1 },
      );

      expect(outcomes).toStrictEqual(["changed", "WrongPassword", "NoPassword", "SessionEnded", "TooManyRequests"]);
    }),
  );

  it.effect("fails each password call the gateway never answers after 20 seconds, and logs the deadline first", () =>
    Effect.gen(function* () {
      const arrived = yield* Queue.unbounded<string>();

      const authSession = yield* authSessionOver(
        HttpClient.make((request) =>
          Queue.offer(arrived, `${request.method} ${String.replace(APP, "")(request.url)}`).pipe(
            Effect.andThen(Effect.never),
          ),
        ),
      );

      const passwordCalls = Effect.all(
        [
          Effect.flip(authSession.requestPasswordReset({ email: "sam@example.com" })),
          Effect.flip(authSession.resetPassword({ token: Redacted.make("t0ken"), newPassword })),
          Effect.flip(authSession.changePassword({ currentPassword: Redacted.make("old one"), newPassword })),
        ],
        { concurrency: "unbounded" },
      );

      const calls = yield* loggedBy(passwordCalls).pipe(Effect.forkChild);

      const requests = yield* Queue.takeN(arrived, 3);

      yield* TestClock.adjust("19999 millis");
      const before = calls.pollUnsafe();

      yield* TestClock.adjust("1 millis");
      // Checked before the join, which would wait for good if a call had no deadline.
      expect({ settledAtDeadline: calls.pollUnsafe() !== undefined }).toStrictEqual({ settledAtDeadline: true });
      const { exit, lines } = yield* Fiber.join(calls);

      expect({
        requests: [...requests].sort(),
        before,
        errors: Exit.map(exit, (errors) => Array.map(errors, ({ _tag }) => _tag)),
        lines: [...lines].sort(),
      }).toStrictEqual({
        requests: [
          "POST /api/auth/change-password",
          "POST /api/auth/request-password-reset",
          "POST /api/auth/reset-password",
        ],
        before: undefined,
        errors: Exit.succeed(["AuthenticationUnavailable", "AuthenticationUnavailable", "AuthenticationUnavailable"]),
        lines: [
          'level=ERROR message="Auth call unavailable" operation=changePassword reason=deadline after=20s',
          'level=ERROR message="Auth call unavailable" operation=requestPasswordReset reason=deadline after=20s',
          'level=ERROR message="Auth call unavailable" operation=resetPassword reason=deadline after=20s',
        ],
      });
    }),
  );

  it.effect("fails each password call whose refusal body stalls after 20 seconds, and logs the deadline first", () =>
    Effect.gen(function* () {
      const arrived = yield* Queue.unbounded<string>();

      const authSession = yield* authSessionOver(
        HttpClient.make((request) =>
          Queue.offer(arrived, `${request.method} ${String.replace(APP, "")(request.url)}`).pipe(
            Effect.as(
              HttpClientResponse.fromWeb(
                request,
                new Response(new ReadableStream(), { status: 400, headers: { "content-type": "application/json" } }),
              ),
            ),
          ),
        ),
      );

      const passwordCalls = Effect.all(
        [
          Effect.flip(authSession.requestPasswordReset({ email: "sam@example.com" })),
          Effect.flip(authSession.resetPassword({ token: Redacted.make("t0ken"), newPassword })),
          Effect.flip(authSession.changePassword({ currentPassword: Redacted.make("old one"), newPassword })),
        ],
        { concurrency: "unbounded" },
      );

      const calls = yield* loggedBy(passwordCalls).pipe(Effect.forkChild);

      yield* Queue.takeN(arrived, 3);

      yield* TestClock.adjust("19999 millis");
      const before = calls.pollUnsafe();

      yield* TestClock.adjust("1 millis");
      // Checked before the join, which would wait for good if a body read had no deadline.
      expect({ settledAtDeadline: calls.pollUnsafe() !== undefined }).toStrictEqual({ settledAtDeadline: true });
      const { exit, lines } = yield* Fiber.join(calls);

      expect({
        before,
        errors: Exit.map(exit, (errors) => Array.map(errors, ({ _tag }) => _tag)),
        lines: [...lines].sort(),
      }).toStrictEqual({
        before: undefined,
        errors: Exit.succeed(["AuthenticationUnavailable", "AuthenticationUnavailable", "AuthenticationUnavailable"]),
        lines: [
          'level=ERROR message="Auth call unavailable" operation=changePassword reason=deadline after=20s',
          'level=ERROR message="Auth call unavailable" operation=requestPasswordReset reason=deadline after=20s',
          'level=ERROR message="Auth call unavailable" operation=resetPassword reason=deadline after=20s',
        ],
      });
    }),
  );

  it.effect("logs why a password call is unavailable before it fails, without the password", () =>
    Effect.gen(function* () {
      const odd = yield* serve({ "POST /api/auth/change-password": { status: 500, body: { code: "BOOM" } } });
      const down = yield* unreachable;

      const unexpected = yield* loggedBy(
        odd.authSession.changePassword({ currentPassword: Redacted.make("old one"), newPassword }),
      );

      const transport = yield* loggedBy(down.requestPasswordReset({ email: "sam@example.com" }));

      expect({
        unexpected: unexpected.lines,
        transport: transport.lines,
        failures: Array.map([unexpected.exit, transport.exit], Exit.isFailure),
        leaked: String.includes("new password")(Array.join([...unexpected.lines, ...transport.lines], "\n")),
      }).toStrictEqual({
        unexpected: [
          'level=ERROR message="Auth call unavailable" operation=changePassword reason="unexpected answer" status=500 code=BOOM',
        ],
        transport: [
          'level=ERROR message="Auth call unavailable" operation=requestPasswordReset reason=transport error=TransportError',
        ],
        failures: [true, true],
        leaked: false,
      });
    }),
  );
});
