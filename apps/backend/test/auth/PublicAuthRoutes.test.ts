import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as String from "effect/String";

import { BetterAuth, Memory } from "@alchemy.run/better-auth";
import { assert, describe, it } from "@effect/vitest";

import { makeAuthOptions } from "@pourover/auth/AuthOptions";

import { onlyPublicAuthRoutes } from "../../src/auth/PublicAuthRoutes.ts";

const betterAuth = BetterAuth({
  ...makeAuthOptions({
    // oxlint-disable-next-line effecttsgo/async-function -- Better Auth's mail hooks return a Promise; these send nothing
    mail: { sendMagicLink: async () => {}, sendVerificationEmail: async () => {}, sendPasswordReset: async () => {} },
    logger: { disabled: true },
  }),
  baseURL: "http://localhost:3000",
  secret: "test-secret-test-secret-test-secret",
  migrate: false,
});

const expectedPublic = [
  "GET /get-session",
  "GET /magic-link/verify",
  "GET /verify-email",
  "POST /change-password",
  "POST /request-password-reset",
  "POST /reset-password",
  "POST /revoke-other-sessions",
  "POST /revoke-sessions",
  "POST /send-verification-email",
  "POST /sign-in/email",
  "POST /sign-in/magic-link",
  "POST /sign-out",
  "POST /sign-up/email",
  "POST /update-user",
];

const expectedClosed = [
  "GET /account-info",
  "GET /admin/get-user",
  "GET /admin/list-users",
  "GET /callback/:id",
  "GET /delete-user/callback",
  "GET /error",
  "GET /list-accounts",
  "GET /list-sessions",
  "GET /ok",
  "GET /reset-password/:token",
  "POST /admin/ban-user",
  "POST /admin/create-user",
  "POST /admin/has-permission",
  "POST /admin/impersonate-user",
  "POST /admin/list-user-sessions",
  "POST /admin/remove-user",
  "POST /admin/revoke-user-session",
  "POST /admin/revoke-user-sessions",
  "POST /admin/set-role",
  "POST /admin/set-user-password",
  "POST /admin/stop-impersonating",
  "POST /admin/unban-user",
  "POST /admin/update-user",
  "POST /callback/:id",
  "POST /change-email",
  "POST /delete-user",
  "POST /get-access-token",
  "POST /get-session",
  "POST /link-social",
  "POST /refresh-token",
  "POST /revoke-session",
  "POST /sign-in/social",
  "POST /unlink-account",
  "POST /update-session",
  "POST /verify-password",
];

const methodsOf = (method: string | ReadonlyArray<string>): ReadonlyArray<string> => {
  if (method === "*") {
    return ["GET", "POST"];
  }

  return Predicate.isString(method) ? [method] : method;
};

const answer = (method: string, path: string) =>
  HttpServerResponse.text("reached").pipe(
    Effect.succeed,
    onlyPublicAuthRoutes,
    Effect.provideService(
      HttpServerRequest.HttpServerRequest,
      HttpServerRequest.fromWeb(new Request(`http://auth.internal${path}`, { method })),
    ),
    Effect.map((response) => (response.status === 404 ? "closed" : "reached")),
  );

describe("onlyPublicAuthRoutes", () => {
  it.effect("classifies every route Better Auth serves, and lets only the public ones reach it", () =>
    Effect.gen(function* () {
      const auth = yield* betterAuth;
      const instance = yield* auth.auth;

      const served = Array.flatMap(Record.values(instance.api), (endpoint): ReadonlyArray<string> =>
        Predicate.isString(endpoint.path)
          ? Array.map(methodsOf(endpoint.options.method), (method) => `${method} ${endpoint.path}`)
          : [],
      );

      const outcomes = yield* Effect.forEach(
        Array.sort(served, Order.String),
        (route) => {
          const [method, path = ""] = String.split(route, " ");

          return answer(
            method,
            `/api/auth${Function.pipe(path, String.replace(":id", "x"), String.replace(":token", "x"))}`,
          ).pipe(Effect.map((outcome) => [route, outcome] as const));
        },
        { concurrency: 1 },
      );

      assert.deepStrictEqual(
        {
          unclassified: Array.filter(
            served,
            (route) => !expectedPublic.includes(route) && !expectedClosed.includes(route),
          ),
          reached: Function.pipe(
            outcomes,
            Array.filter(([, outcome]) => outcome === "reached"),
            Array.map(([route]) => route),
          ),
          closed: Function.pipe(
            outcomes,
            Array.filter(([, outcome]) => outcome === "closed"),
            Array.map(([route]) => route),
          ),
        },
        { unclassified: [], reached: expectedPublic, closed: expectedClosed },
      );
    }).pipe(Effect.provide([Memory(), Alchemy.RuntimeContext.phantom])),
  );

  it.effect("refuses another spelling of a public route rather than normalizing it", () =>
    Effect.gen(function* () {
      const variants = [
        "/api/auth/sign-in/email/",
        "/api/auth/reset-password/",
        "/api/auth//sign-in/email",
        "/api/auth/SIGN-IN/email",
        "/api/auth/sign-in/%65mail",
        "/api/auth/sign-in%2Femail",
        "/api/auth/sign-in/email;x",
        "/api/AUTH/sign-in/email",
        "/auth/sign-in/email",
      ];

      const outcomes = yield* Effect.forEach(
        variants,
        (path) => answer("POST", path).pipe(Effect.map((outcome) => `${path} ${outcome}`)),
        { concurrency: 1 },
      );

      assert.deepStrictEqual(
        outcomes,
        Array.map(variants, (path) => `${path} closed`),
      );
    }),
  );

  // The mailed link names the www-app page with the token in its query, so Better Auth's own link stays closed.
  it.effect("keeps Better Auth's reset link, with its token in the path, closed in every spelling", () =>
    Effect.gen(function* () {
      const variants = [
        "/api/auth/reset-password/Rk8sWz4yHb6nJc1fGd5aEu0q",
        "/api/auth/reset-password/",
        "/api/auth/reset-password",
        "/api/auth/reset-password/Rk8s/x",
        "/api/auth/reset-password/Rk8s%2Fx",
        "/api/auth/reset-password/..%2Fadmin",
        "/api/auth/reset-password/Rk8s-x",
        "/api/auth/RESET-PASSWORD/Rk8s",
      ];

      const outcomes = yield* Effect.forEach(
        variants,
        (path) => answer("GET", path).pipe(Effect.map((outcome) => `${path} ${outcome}`)),
        { concurrency: 1 },
      );

      assert.deepStrictEqual(outcomes, [
        "/api/auth/reset-password/Rk8sWz4yHb6nJc1fGd5aEu0q closed",
        "/api/auth/reset-password/ closed",
        "/api/auth/reset-password closed",
        "/api/auth/reset-password/Rk8s/x closed",
        "/api/auth/reset-password/Rk8s%2Fx closed",
        "/api/auth/reset-password/..%2Fadmin closed",
        "/api/auth/reset-password/Rk8s-x closed",
        "/api/auth/RESET-PASSWORD/Rk8s closed",
      ]);
    }),
  );
});
