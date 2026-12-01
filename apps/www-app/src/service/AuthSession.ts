import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { Api } from "@pourover/api";
import { AuthenticationUnavailable } from "@pourover/api/Me";
import type { Actor } from "@pourover/auth/Identity";

export class InvalidCredentials extends Schema.TaggedError<InvalidCredentials, { readonly brand: unique symbol }>()(
  "InvalidCredentials",
  {},
) {}

export class EmailNotVerified extends Schema.TaggedError<EmailNotVerified, { readonly brand: unique symbol }>()(
  "EmailNotVerified",
  {},
) {}

export class SignUpRejected extends Schema.TaggedError<SignUpRejected, { readonly brand: unique symbol }>()(
  "SignUpRejected",
  {},
) {}

/** The gateway's rate limit refused the write; its `Retry-After` is 60 seconds (`apps/backend/src/api/AuthRateLimit.ts`). */
export class TooManyRequests extends Schema.TaggedError<TooManyRequests, { readonly brand: unique symbol }>()(
  "TooManyRequests",
  {},
) {}

/** The reset link expired, was used, or names an account that no longer exists. */
export class ResetLinkInvalid extends Schema.TaggedError<ResetLinkInvalid, { readonly brand: unique symbol }>()(
  "ResetLinkInvalid",
  {},
) {}

/** The new password is too short or too long for Better Auth (8 to 128 characters). */
export class PasswordRejected extends Schema.TaggedError<PasswordRejected, { readonly brand: unique symbol }>()(
  "PasswordRejected",
  {},
) {}

export class WrongPassword extends Schema.TaggedError<WrongPassword, { readonly brand: unique symbol }>()(
  "WrongPassword",
  {},
) {}

/** The account signs in by email link only, so it has no password to change. */
export class NoPassword extends Schema.TaggedError<NoPassword, { readonly brand: unique symbol }>()("NoPassword", {}) {}

/** The session ended before the change reached the auth Worker. */
export class SessionEnded extends Schema.TaggedError<SessionEnded, { readonly brand: unique symbol }>()(
  "SessionEnded",
  {},
) {}

export { AuthenticationUnavailable };

type Credentials = { readonly email: string; readonly password: Redacted.Redacted };

type Registration = Credentials & { readonly name: string };

export type AuthSessionService = {
  readonly current: Effect.Effect<Option.Option<Actor>, AuthenticationUnavailable>;
  readonly signIn: (input: {
    readonly credentials: Credentials;
    readonly callbackURL: string;
  }) => Effect.Effect<Actor, InvalidCredentials | EmailNotVerified | AuthenticationUnavailable>;
  readonly signUp: (input: {
    readonly registration: Registration;
    readonly callbackURL: string;
  }) => Effect.Effect<void, SignUpRejected | AuthenticationUnavailable>;
  readonly sendMagicLink: (input: {
    readonly email: string;
    readonly callbackURL: string;
  }) => Effect.Effect<void, AuthenticationUnavailable>;
  readonly signOut: Effect.Effect<void, AuthenticationUnavailable>;
  /** Answers alike for every address; the auth Worker mails a link only to an account with a password. */
  readonly requestPasswordReset: (input: {
    readonly email: string;
  }) => Effect.Effect<void, TooManyRequests | AuthenticationUnavailable>;
  /** Sends the token in the request body only, never in the URL. */
  readonly resetPassword: (input: {
    readonly token: Redacted.Redacted;
    readonly newPassword: Redacted.Redacted;
  }) => Effect.Effect<void, ResetLinkInvalid | PasswordRejected | TooManyRequests | AuthenticationUnavailable>;
  /** Ends every other session of the user; this one continues on a new session cookie. */
  readonly changePassword: (input: {
    readonly currentPassword: Redacted.Redacted;
    readonly newPassword: Redacted.Redacted;
  }) => Effect.Effect<
    void,
    WrongPassword | NoPassword | PasswordRejected | SessionEnded | TooManyRequests | AuthenticationUnavailable
  >;
  readonly signedInEmail: Effect.Effect<Option.Option<string>, AuthenticationUnavailable>;
};

const AUTH_BASE_PATH = "/api/auth";

const CALL_DEADLINE = Duration.seconds(20);

const BetterAuthFailure = Schema.Struct({ code: Schema.String });

const decodeFailure = Schema.decodeUnknownEffect(BetterAuthFailure);

const failureCode = (response: HttpClientResponse.HttpClientResponse) =>
  response.json.pipe(
    Effect.flatMap(decodeFailure),
    Effect.map(({ code }) => code),
    Effect.option,
  );

const SessionUser = Schema.NullOr(Schema.Struct({ user: Schema.Struct({ email: Schema.String }) }));

const decodeSessionUser = Schema.decodeUnknownEffect(SessionUser);

const unavailable = () => AuthenticationUnavailable.make({});

const withinDeadline = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.timeoutOrElse(effect, { duration: CALL_DEADLINE, orElse: () => Effect.fail(unavailable()) });

type AuthBody = Readonly<Record<string, string>>;

type PasswordOperation = "requestPasswordReset" | "resetPassword" | "changePassword";

/** Logs why a password call is shown as unavailable, then fails with it. No address, token or password is logged. */
const unavailableBecause = (operation: PasswordOperation, reason: string, detail: Record<string, string | number>) =>
  Effect.logError("Auth call unavailable").pipe(
    Effect.annotateLogs({ operation, reason, ...detail }),
    Effect.andThen(Effect.fail(unavailable())),
  );

/** A refusal the caller can act on: the status, Better Auth's code, and the error it becomes. */
type Refusal<E> = readonly [status: number, code: string, refuse: () => E];

const refusedWith = Effect.fnUntraced(function* <E>(
  operation: PasswordOperation,
  response: HttpClientResponse.HttpClientResponse,
  refusals: ReadonlyArray<Refusal<E>>,
) {
  const answered = yield* failureCode(response);
  const code = Option.getOrElse(answered, () => "");

  if (response.status === 429) {
    return yield* TooManyRequests.make({});
  }

  const refusal = Array.findFirst(refusals, ([status, known]) => status === response.status && known === code);

  return yield* Option.match(refusal, {
    onNone: () => unavailableBecause(operation, "unexpected answer", { status: response.status, code }),
    onSome: ([, , refuse]) => Effect.fail(refuse()),
  });
});

const expectOk = (response: HttpClientResponse.HttpClientResponse) =>
  response.status === 200 ? Effect.void : Effect.fail(unavailable());

export class AuthSession extends Context.Service<AuthSession, AuthSessionService>()(
  "@pourover/www-app/service/AuthSession",
  {
    make: Effect.fnUntraced(function* (appOrigin: string) {
      const http = yield* HttpClient.HttpClient;
      const api = yield* HttpApiClient.make(Api, { baseUrl: appOrigin });

      const post = (path: string, body: AuthBody) =>
        http
          .execute(
            HttpClientRequest.post(`${appOrigin}${AUTH_BASE_PATH}${path}`).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
          )
          .pipe(Effect.mapError(unavailable));

      const current = api.me.get().pipe(
        Effect.asSome,
        Effect.catchTag("Unauthorized", () => Effect.succeedNone),
        Effect.mapError(unavailable),
        withinDeadline,
      );

      const refusedSignIn = Effect.fnUntraced(function* (response: HttpClientResponse.HttpClientResponse) {
        const code = yield* failureCode(response);

        return yield* Match.value({ status: response.status, code: Option.getOrElse(code, () => "") }).pipe(
          Match.when({ status: 401 }, () => InvalidCredentials.make({})),
          Match.when({ status: 400, code: "INVALID_EMAIL" }, () => InvalidCredentials.make({})),
          Match.when({ status: 403, code: "EMAIL_NOT_VERIFIED" }, () => EmailNotVerified.make({})),
          Match.orElse(unavailable),
        );
      });

      // Better Auth sends the verification mail again to an unverified account, and its link lands on `callbackURL`.
      const signIn = Effect.fn("AuthSession.signIn")(function* ({
        credentials: { email, password },
        callbackURL,
      }: {
        readonly credentials: Credentials;
        readonly callbackURL: string;
      }) {
        const response = yield* post("/sign-in/email", { email, password: Redacted.value(password), callbackURL });

        if (response.status !== 200) {
          return yield* refusedSignIn(response);
        }

        const actor = yield* current;

        return yield* Effect.fromOption(actor).pipe(Effect.mapError(unavailable));
      }, withinDeadline);

      const signUp = Effect.fn("AuthSession.signUp")(function* ({
        registration: { name, email, password },
        callbackURL,
      }: {
        readonly registration: Registration;
        readonly callbackURL: string;
      }) {
        const response = yield* post("/sign-up/email", {
          name,
          email,
          password: Redacted.value(password),
          callbackURL,
        });

        return yield* response.status === 400 ? Effect.fail(SignUpRejected.make({})) : expectOk(response);
      }, withinDeadline);

      const sendMagicLink = Effect.fn("AuthSession.sendMagicLink")(function* ({
        email,
        callbackURL,
      }: {
        readonly email: string;
        readonly callbackURL: string;
      }) {
        const response = yield* post("/sign-in/magic-link", { email, callbackURL });

        return yield* expectOk(response);
      }, withinDeadline);

      const signOut = post("/sign-out", {}).pipe(Effect.flatMap(expectOk), withinDeadline);

      const passwordCall = <E>(
        operation: PasswordOperation,
        path: string,
        body: AuthBody,
        refusals: ReadonlyArray<Refusal<E>>,
      ) =>
        http
          .execute(
            HttpClientRequest.post(`${appOrigin}${AUTH_BASE_PATH}${path}`).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
          )
          .pipe(
            Effect.catchTag("HttpClientError", (error) =>
              unavailableBecause(operation, "transport", { error: error.reason._tag }),
            ),
            Effect.flatMap((response) =>
              response.status === 200 ? Effect.void : refusedWith(operation, response, refusals),
            ),
            Effect.timeoutOrElse({
              duration: CALL_DEADLINE,
              orElse: () => unavailableBecause(operation, "deadline", { after: Duration.format(CALL_DEADLINE) }),
            }),
            Effect.withSpan(`AuthSession.${operation}`),
          );

      const rejectedPassword: ReadonlyArray<Refusal<PasswordRejected>> = [
        [400, "PASSWORD_TOO_SHORT", () => PasswordRejected.make({})],
        [400, "PASSWORD_TOO_LONG", () => PasswordRejected.make({})],
      ];

      const requestPasswordReset = ({ email }: { readonly email: string }) =>
        passwordCall<never>("requestPasswordReset", "/request-password-reset", { email }, []);

      const resetPassword = ({
        token,
        newPassword,
      }: {
        readonly token: Redacted.Redacted;
        readonly newPassword: Redacted.Redacted;
      }) =>
        passwordCall<ResetLinkInvalid | PasswordRejected>(
          "resetPassword",
          "/reset-password",
          { token: Redacted.value(token), newPassword: Redacted.value(newPassword) },
          [
            [400, "INVALID_TOKEN", () => ResetLinkInvalid.make({})],
            // The account was deleted after the link was mailed (authentication guide section 13).
            [400, "USER_NOT_FOUND", () => ResetLinkInvalid.make({})],
            ...rejectedPassword,
          ],
        );

      const changePassword = ({
        currentPassword,
        newPassword,
      }: {
        readonly currentPassword: Redacted.Redacted;
        readonly newPassword: Redacted.Redacted;
      }) =>
        passwordCall<WrongPassword | NoPassword | SessionEnded | PasswordRejected>(
          "changePassword",
          "/change-password",
          { currentPassword: Redacted.value(currentPassword), newPassword: Redacted.value(newPassword) },
          [
            [400, "INVALID_PASSWORD", () => WrongPassword.make({})],
            [400, "CREDENTIAL_ACCOUNT_NOT_FOUND", () => NoPassword.make({})],
            [401, "UNAUTHORIZED", () => SessionEnded.make({})],
            ...rejectedPassword,
          ],
        );

      const signedInEmail = Effect.gen(function* () {
        const response = yield* http.get(`${appOrigin}${AUTH_BASE_PATH}/get-session?disableRefresh=true`);

        yield* expectOk(response);

        const body = yield* response.json;
        const sessionUser = yield* decodeSessionUser(body);

        return Option.map(Option.fromNullOr(sessionUser), ({ user }) => user.email);
      }).pipe(Effect.mapError(unavailable), withinDeadline, Effect.withSpan("AuthSession.signedInEmail"));

      return {
        current,
        signIn,
        signUp,
        sendMagicLink,
        signOut,
        signedInEmail,
        requestPasswordReset,
        resetPassword,
        changePassword,
      };
    }),
  },
) {
  static readonly layerAt = (appOrigin: string) => Layer.effect(this, this.make(appOrigin));
}
