import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

const publicAuthRoutes: ReadonlyArray<readonly ["GET" | "POST", string]> = [
  ["POST", "/api/auth/sign-up/email"],
  ["POST", "/api/auth/sign-in/email"],
  ["POST", "/api/auth/sign-in/magic-link"],
  ["GET", "/api/auth/magic-link/verify"],
  ["POST", "/api/auth/send-verification-email"],
  ["GET", "/api/auth/verify-email"],
  ["GET", "/api/auth/get-session"],
  ["POST", "/api/auth/update-user"],
  ["POST", "/api/auth/sign-out"],
  ["POST", "/api/auth/revoke-sessions"],
  ["POST", "/api/auth/revoke-other-sessions"],
  ["POST", "/api/auth/change-password"],
  ["POST", "/api/auth/request-password-reset"],
  ["POST", "/api/auth/reset-password"],
];

const allowed: ReadonlySet<string> = new Set(Array.map(publicAuthRoutes, ([method, path]) => `${method} ${path}`));

const isPublicAuthRoute = (method: string, url: string) => {
  const { pathname } = new URL(url);

  return allowed.has(`${method} ${pathname}`);
};

/** Answers an empty 404 for any request outside `publicAuthRoutes`, before Better Auth reads it. */
export const onlyPublicAuthRoutes = <E, R>(handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
  Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
    isPublicAuthRoute(request.method, request.originalUrl)
      ? handler
      : Effect.succeed(HttpServerResponse.empty({ status: 404 })),
  );
