import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { AuthWorker } from "@pourover/backend/auth/binding";
import { serveAuthRpcs } from "@pourover/backend/auth/Session";

import {
  BROWSER_PASSWORD,
  BROWSER_RESET_TOKEN,
  STALE_SESSION_AGE,
  browserEmailOf,
  hasStaleSession,
  userIdOf,
} from "../BrowserUsers.ts";

const sessionUserId = (headers: Headers) =>
  Option.fromNullishOr(/(?:^|;\s*)session=([^;]+)/u.exec(headers.get("cookie") ?? "")?.[1]);

const RENEWED_COOKIE = "session-renewed=1";

const isRenewed = (headers: Headers) => String.split(headers.get("cookie") ?? "", /;\s*/u).includes(RENEWED_COOKIE);

const sessionStartOf = (userId: string, headers: Headers) =>
  Effect.map(DateTime.now, (now) =>
    DateTime.toDate(
      hasStaleSession(userId) && !isRenewed(headers) ? DateTime.subtractDuration(now, STALE_SESSION_AGE) : now,
    ),
  );

const Credentials = Schema.Struct({ email: Schema.String, password: Schema.String });

const decodeCredentials = Schema.decodeUnknownOption(Schema.fromJsonString(Credentials));

const decodeReset = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ token: Schema.String })));

const decodeChange = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ currentPassword: Schema.String, newPassword: Schema.String })),
);

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const json = (status: number, body: Schema.Json, ...cookies: ReadonlyArray<string>) =>
  encodeJson(body).pipe(
    Effect.orDie,
    Effect.map(
      (text) =>
        new Response(text, {
          status,
          headers: [
            ["content-type", "application/json"],
            ...Array.map(cookies, (cookie): [string, string] => ["set-cookie", cookie]),
          ],
        }),
    ),
  );

const renewal = (userId: string, headers: Headers) =>
  Option.contains(sessionUserId(headers), userId) ? [`${RENEWED_COOKIE}; Path=/; HttpOnly; SameSite=Lax`] : [];

const signIn = ({ email, password }: typeof Credentials.Type, headers: Headers) =>
  password === BROWSER_PASSWORD
    ? json(
        200,
        { redirect: false },
        `session=${userIdOf(email)}; Path=/; HttpOnly; SameSite=Lax`,
        ...renewal(userIdOf(email), headers),
      )
    : json(401, { code: "INVALID_EMAIL_OR_PASSWORD" });

const forwarded = (request: Request) =>
  encodeJson({ url: request.url, host: request.headers.get("host") }).pipe(
    Effect.orDie,
    Effect.map(
      (text) =>
        new Response(text, {
          status: 302,
          headers: [
            ["content-type", "application/json"],
            ["location", "/signed-in"],
            ["set-cookie", "__Secure-better-auth.session_token=t1; Path=/; HttpOnly; Secure; SameSite=Lax"],
            ["set-cookie", "__Secure-better-auth.session_data=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax"],
          ],
        }),
    ),
  );

const sessionOf = (headers: Headers) =>
  Option.match(sessionUserId(headers), {
    onNone: () => null,
    onSome: (id) => ({ session: { userId: id }, user: { id, email: browserEmailOf(id) } }),
  });

const answer = (request: Request, body: string) => {
  const { pathname } = new URL(request.url);

  if (pathname === "/api/auth/get-session") {
    return json(200, sessionOf(request.headers));
  }

  if (pathname === "/api/auth/sign-out") {
    return json(
      200,
      { success: true },
      "session=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax",
      "session-renewed=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax",
    );
  }

  if (pathname === "/api/auth/sign-in/magic-link") {
    return json(200, { status: true });
  }

  // Better Auth's answer for every address (`better-auth/dist/api/routes/password.mjs:87-90` at 1.7.10); nothing is mailed.
  if (pathname === "/api/auth/request-password-reset") {
    return json(200, {
      status: true,
      message: "If this email exists in our system, check your email for the reset link",
    });
  }

  if (pathname === "/api/auth/reset-password") {
    return Option.exists(decodeReset(body), ({ token }) => token === BROWSER_RESET_TOKEN)
      ? json(200, { status: true })
      : json(400, { code: "INVALID_TOKEN" });
  }

  // The real change ends every session and issues a new one; this stub keeps the session it was sent.
  if (pathname === "/api/auth/change-password") {
    if (Option.isNone(sessionUserId(request.headers))) {
      return json(401, { code: "UNAUTHORIZED" });
    }

    return Option.exists(decodeChange(body), ({ currentPassword }) => currentPassword === BROWSER_PASSWORD)
      ? json(200, { token: null, user: {} })
      : json(400, { code: "INVALID_PASSWORD" });
  }

  return Option.match(pathname === "/api/auth/sign-in/email" ? decodeCredentials(body) : Option.none(), {
    onNone: () => forwarded(request),
    onSome: (credentials) => signIn(credentials, request.headers),
  });
};

export default AuthWorker.make(
  { main: import.meta.url },
  Effect.gen(function* () {
    const call = yield* serveAuthRpcs(
      {
        api: {
          getSession: ({ headers }) =>
            Option.match(sessionUserId(headers), {
              onNone: () => Effect.succeed(null),
              onSome: (id) =>
                sessionStartOf(id, headers).pipe(
                  Effect.map((createdAt) => ({
                    user: { id, role: "client", status: "created" },
                    session: { createdAt },
                  })),
                ),
            }),
        },
        auth: Effect.die("the www-app stub serves no account write"),
      },
      Option.none(),
    );

    return {
      fetch: Effect.gen(function* () {
        const incoming = yield* HttpServerRequest.HttpServerRequest;
        const request = yield* HttpServerRequest.toWeb(incoming).pipe(Effect.orDie);
        const body = yield* Effect.promise(() => request.text());
        const response = yield* answer(request, body);

        return HttpServerResponse.raw(response, { status: response.status });
      }),
      call,
    };
  }),
);
