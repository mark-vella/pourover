import * as Array from "effect/Array";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Function from "effect/Function";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { BetterAuth } from "@alchemy.run/better-auth";
import { expect } from "@effect/vitest";

import type { MailLink } from "@pourover/auth";
import { makeRedactingAuthLogger } from "@pourover/auth/AuthLogger";
import { makeAuthOptions } from "@pourover/auth/AuthOptions";
import { AccountDeleted, AccountWriteRpcs } from "@pourover/auth/AuthRpcs";

import { onlyPublicAuthRoutes } from "../../src/auth/PublicAuthRoutes.ts";
import { loadActor, serveAuthRpcs } from "../../src/auth/Session.ts";
import {
  type CloudflareNativeRpcStubCall,
  // oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- This factory builds a transport client, not an Effect service implementation.
  makeCloudflareNativeRpcClient,
} from "../../src/rpc/CloudflareNativeRpcClient.ts";
import type { CloudflareNativeRpcHandler } from "../../src/rpc/CloudflareNativeRpcHandler.ts";
import { withLogLines } from "./withLogLines.ts";

/**
 * The password change and reset scenarios, run through the auth Worker's own route filter (`onlyPublicAuthRoutes`)
 * over whichever Better Auth `Database` the caller provides: `password.test.ts` on the memory adapter and
 * `password.postgres.test.ts` on Postgres through Drizzle.
 */

const origin = "http://localhost:3000";

const firstPassword = "correct horse battery";

const secondPassword = "staple tram ladder";

const accountWriteKey = Redacted.make("8e1c4b7a2f9d03e6b5a8c1d4f7e0a3b6c9d2e5f8a1b4c7d0e3f6a9b2c5d8e1f4");

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const decodeCode = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ code: Schema.String })));

const decodeUserId = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ user: Schema.Struct({ id: Schema.String }) })),
);

type Answer = {
  readonly status: number;
  readonly text: string;
  readonly type: string | null;
  readonly cookie: string;
  readonly location: string | null;
};

const nativeStub =
  (serverCall: CloudflareNativeRpcHandler, calleeContext: Context.Context<never>): CloudflareNativeRpcStubCall =>
  (request) =>
    serverCall(structuredClone(request)).pipe(
      Effect.updateContext((_callerContext: Context.Context<never>) => calleeContext),
      Effect.map((batch) => structuredClone(batch)),
    );

/**
 * Better Auth's scrypt costs about 90 ms a call on an idle machine (N 16384, r 16 in `@better-auth/utils`), and the
 * slowest scenario makes about fifteen, so a busy machine took one past its 5-second timeout. No scenario is about the
 * hash, so the harness swaps in a cheap one through Better Auth's own option, as Better Auth's test instance does
 * (`better-auth/dist/test-utils/test-instance.mjs:28-31`, `:100` at 1.7.10). The hook's current-password check still
 * runs, because it calls `ctx.context.password.verify`, which is this one (`context/create-context.mjs:183-184`).
 */
const testPassword = {
  hash: (password: string) => Promise.resolve(`test-password:${password}`),
  verify: ({ hash, password }: { readonly hash: string; readonly password: string }) =>
    Promise.resolve(hash === `test-password:${password}`),
};

const harness = Effect.gen(function* () {
  const logger = yield* makeRedactingAuthLogger;
  const mailed = yield* Queue.unbounded<MailLink>();
  const magicLinks = yield* Queue.unbounded<MailLink>();
  const verifications = yield* Queue.unbounded<MailLink>();

  const options = makeAuthOptions({
    mail: {
      sendMagicLink: (link) => Promise.resolve(void Queue.offerUnsafe(magicLinks, link)),
      sendVerificationEmail: (link) => Promise.resolve(void Queue.offerUnsafe(verifications, link)),
      sendPasswordReset: (link) => Promise.resolve(void Queue.offerUnsafe(mailed, link)),
    },
    logger,
  });

  const auth = yield* BetterAuth({
    ...options,
    emailAndPassword: { ...options.emailAndPassword, password: testPassword },
    baseURL: origin,
    secret: "synthetic-secret-for-the-password-scenarios",
    migrate: false,
  });

  const fetch = onlyPublicAuthRoutes(auth.fetch);

  const send = Effect.fnUntraced(function* (request: Request) {
    const response = yield* fetch.pipe(
      Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(request)),
      Effect.map(HttpServerResponse.toWeb),
    );

    const text = yield* Effect.promise(() => response.text());

    const issued = Function.pipe(
      response.headers.getSetCookie(),
      Array.map((setCookie) => String.split(setCookie, ";")[0] ?? ""),
      Array.filter((pair) => !String.endsWith("=")(pair)),
      Array.join("; "),
    );

    return {
      status: response.status,
      text,
      type: response.headers.get("content-type"),
      cookie: issued,
      location: response.headers.get("location"),
    } satisfies Answer;
  });

  const post = Effect.fnUntraced(function* (path: string, body: Schema.Json, cookie = "") {
    const encoded = yield* encodeJson(body).pipe(Effect.orDie);

    return yield* send(
      new Request(`${origin}/api/auth${path}`, {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/json", origin, cookie },
        body: encoded,
      }),
    );
  });

  const context = Effect.flatMap(auth.auth, (instance) => Effect.promise(() => instance.$context));

  const signUp = Effect.fnUntraced(function* (
    email: string,
    { verified = true }: { readonly verified?: boolean } = {},
  ) {
    const answer = yield* post("/sign-up/email", { email, password: firstPassword, name: "Ada" });
    const { user } = yield* decodeUserId(answer.text);

    if (verified) {
      const { internalAdapter } = yield* context;

      yield* Effect.promise(() => internalAdapter.updateUser(user.id, { emailVerified: true }));
    }

    return user.id;
  });

  /** A user with no `credential` account, as `CreateEmployeeAccount` and a magic-link sign-up leave one. */
  const createPasswordless = Effect.fnUntraced(function* (email: string) {
    const { internalAdapter } = yield* context;

    const created = yield* Effect.promise(() =>
      internalAdapter.createUser({ email, name: "Grace", emailVerified: true }, { method: "admin" }),
    );

    return created.id;
  });

  const signIn = (email: string, password: string) => post("/sign-in/email", { email, password });

  /** Signs in through a magic link, which creates a user with no `credential` account when the address is new. */
  const signInByLink = Effect.fnUntraced(function* (email: string) {
    yield* post("/sign-in/magic-link", { email });
    const link = yield* Queue.take(magicLinks);

    return yield* send(new Request(link.url, { redirect: "manual", headers: { origin } }));
  });

  const actorOf = (cookie: string) =>
    loadActor(auth.api.getSession, cookie).pipe(Effect.map((actor) => (actor === null ? null : actor.userId)));

  // A missing mail fails the test through the runner's timeout: `it.effect` runs on a test clock nothing moves.
  const nextMail = Queue.take(mailed);

  const mailCount = Queue.size(mailed);

  const verificationCount = Queue.size(verifications);

  /** Pending reset links, of every user or of one. */
  const resetRows = Effect.fnUntraced(function* (userId?: string) {
    const { adapter } = yield* context;

    const rows = yield* Effect.promise(() =>
      adapter.findMany<{ readonly identifier: string }>({
        model: "verification",
        where: [
          { field: "identifier", operator: "starts_with", value: "reset-password:" },
          ...Array.fromNullishOr(userId === undefined ? null : { field: "value", value: userId }),
        ],
      }),
    );

    return rows.length;
  });

  /** Stored rows of one mailed reset link: 1 while it is live, 0 once it is spent or deleted. */
  const linkRows = Effect.fnUntraced(function* (token: string) {
    const { adapter } = yield* context;

    const rows = yield* Effect.promise(() =>
      adapter.findMany<{ readonly identifier: string }>({
        model: "verification",
        where: [{ field: "identifier", value: `reset-password:${token}` }],
      }),
    );

    return rows.length;
  });

  /** The next delete of `verification` rows rejects once, as a database that fails mid-request does. */
  const failNextLinkDelete = Effect.gen(function* () {
    const { adapter } = yield* context;
    const { deleteMany } = adapter;

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        adapter.deleteMany = (input) => {
          if (input.model !== "verification") {
            return deleteMany(input);
          }

          adapter.deleteMany = deleteMany;

          return Promise.reject(new Error("connection terminated"));
        };
      }),
      () =>
        Effect.sync(() => {
          adapter.deleteMany = deleteMany;
        }),
    );
  });

  /** The next read of a `session` row rejects once, as a dropped connection does; Better Auth reads that as none. */
  const failNextSessionRead = Effect.gen(function* () {
    const { adapter } = yield* context;
    const { findOne } = adapter;

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        adapter.findOne = (input) => {
          if (input.model !== "session") {
            return findOne(input);
          }

          adapter.findOne = findOne;

          return Promise.reject(new Error("connection terminated"));
        };
      }),
      () =>
        Effect.sync(() => {
          adapter.findOne = findOne;
        }),
    );
  });

  /**
   * The next password write rejects once. It is Better Auth's last step of a reset, after the token is spent and the
   * sessions are ended (`better-auth/dist/utils/password.mjs:31-45` at 1.7.10).
   */
  const failNextPasswordWrite = Effect.gen(function* () {
    const { internalAdapter } = yield* context;
    const updatePassword = internalAdapter.updatePassword.bind(internalAdapter);

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        internalAdapter.updatePassword = () => {
          internalAdapter.updatePassword = updatePassword;

          return Promise.reject(new Error("connection terminated"));
        };
      }),
      () =>
        Effect.sync(() => {
          internalAdapter.updatePassword = updatePassword;
        }),
    );
  });

  /**
   * The next account link rejects once. It is Better Auth's write after `createUser` in a sign-up
   * (`better-auth/dist/api/routes/sign-up.mjs:213-239` at 1.7.10).
   */
  const failNextAccountLink = Effect.gen(function* () {
    const { internalAdapter } = yield* context;
    const linkAccount = internalAdapter.linkAccount.bind(internalAdapter);

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        internalAdapter.linkAccount = () => {
          internalAdapter.linkAccount = linkAccount;

          return Promise.reject(new Error("connection terminated"));
        };
      }),
      () =>
        Effect.sync(() => {
          internalAdapter.linkAccount = linkAccount;
        }),
    );
  });

  /**
   * The next session write rejects once. It is Better Auth's last step of a change, after the sessions are ended and
   * the password is written (`better-auth/dist/api/routes/update-user.mjs:173-181` at 1.7.10).
   */
  const failNextSessionCreate = Effect.gen(function* () {
    const { internalAdapter } = yield* context;
    const createSession = internalAdapter.createSession.bind(internalAdapter);

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        internalAdapter.createSession = () => {
          internalAdapter.createSession = createSession;

          return Promise.reject(new Error("connection terminated"));
        };
      }),
      () =>
        Effect.sync(() => {
          internalAdapter.createSession = createSession;
        }),
    );
  });

  const expireResetTokens = Effect.gen(function* () {
    const { adapter } = yield* context;
    const past = DateTime.toDate(DateTime.makeUnsafe("2026-01-01T00:00:00Z"));

    yield* Effect.promise(() =>
      adapter.updateMany({
        model: "verification",
        where: [{ field: "identifier", operator: "starts_with", value: "reset-password:" }],
        update: { expiresAt: past },
      }),
    );
  });

  const deleteAuthUser = Effect.fnUntraced(function* (userId: string) {
    const serverCall = yield* serveAuthRpcs(auth, Option.some(accountWriteKey));
    const callerContext = yield* Effect.context();
    const client = yield* makeCloudflareNativeRpcClient(AccountWriteRpcs, nativeStub(serverCall, callerContext));

    return yield* client.DeleteAuthUser({ userId, accountWriteKey });
  });

  const credentialsOf = Effect.fnUntraced(function* (email: string) {
    const { internalAdapter } = yield* context;
    const found = yield* Effect.promise(() => internalAdapter.findUserByEmail(email, { includeAccounts: true }));

    return found === null
      ? null
      : {
          emailVerified: found.user.emailVerified,
          accounts: Array.map(found.accounts, ({ providerId }) => providerId),
        };
  });

  return {
    post,
    signUp,
    createPasswordless,
    signIn,
    signInByLink,
    actorOf,
    nextMail,
    mailCount,
    verificationCount,
    resetRows,
    linkRows,
    failNextLinkDelete,
    failNextSessionRead,
    failNextPasswordWrite,
    failNextAccountLink,
    failNextSessionCreate,
    expireResetTokens,
    deleteAuthUser,
    credentialsOf,
  };
});

/** The message of the error a planted write died with. */
const defectOf = <A, E>(exit: Exit.Exit<A, E>) =>
  Function.pipe(
    Exit.findDefect(exit),
    Result.getSuccess,
    Option.filter(Predicate.isError),
    Option.map(({ message }) => message),
  );

const codeOf = ({ text }: Answer) => Option.getOrUndefined(Option.map(decodeCode(text), ({ code }) => code));

/** The token of a mailed link, read from its query as the www-app's reset page reads it. */
const tokenOf = (link: MailLink) =>
  Effect.fromOption(Option.fromNullishOr(new URL(link.url).searchParams.get("token")));

/** The link with its token replaced, so an expectation can name its shape. */
const withTokenMarked = (link: MailLink, token: string) => String.replace(token, "<token>")(link.url);

const requestLink = Effect.fnUntraced(function* (scenario: Effect.Success<typeof harness>, email: string) {
  const requested = yield* scenario.post("/request-password-reset", { email });
  const link = yield* scenario.nextMail;
  const token = yield* tokenOf(link);

  return { requested, link, token };
});

const resetThroughLink = Effect.fnUntraced(function* (
  scenario: Effect.Success<typeof harness>,
  email: string,
  newPassword: string,
) {
  const { requested, link, token } = yield* requestLink(scenario, email);
  const reset = yield* scenario.post("/reset-password", { token, newPassword });

  return { requested, link, token, reset };
});

/** Sign in twice, change the password on one session: the other ends, the old password fails, the new one works. */
export const changeEndsOtherSessions = Effect.gen(function* () {
  const scenario = yield* harness;
  const userId = yield* scenario.signUp("ada@example.com");
  const laptop = yield* scenario.signIn("ada@example.com", firstPassword);
  const phone = yield* scenario.signIn("ada@example.com", firstPassword);

  // The client asks to keep its other sessions; the auth Worker ends them anyway.
  const changed = yield* scenario.post(
    "/change-password",
    { currentPassword: firstPassword, newPassword: secondPassword, revokeOtherSessions: false },
    laptop.cookie,
  );

  const laptopNow = yield* scenario.actorOf(changed.cookie);
  const laptopBefore = yield* scenario.actorOf(laptop.cookie);
  const phoneNow = yield* scenario.actorOf(phone.cookie);
  const oldPassword = yield* scenario.signIn("ada@example.com", firstPassword);
  const newPassword = yield* scenario.signIn("ada@example.com", secondPassword);

  expect({
    changed: changed.status,
    laptopNow,
    laptopBefore,
    phoneNow,
    oldPassword: oldPassword.status,
    newPassword: newPassword.status,
  }).toStrictEqual({
    changed: 200,
    laptopNow: userId,
    laptopBefore: null,
    phoneNow: null,
    oldPassword: 401,
    newPassword: 200,
  });
});

/** A wrong current password changes nothing and ends no session. */
export const changeRefusesWrongPassword = Effect.gen(function* () {
  const scenario = yield* harness;
  const userId = yield* scenario.signUp("ada@example.com");
  const laptop = yield* scenario.signIn("ada@example.com", firstPassword);
  const phone = yield* scenario.signIn("ada@example.com", firstPassword);

  const refused = yield* scenario.post(
    "/change-password",
    { currentPassword: "not the password", newPassword: secondPassword },
    laptop.cookie,
  );

  const phoneNow = yield* scenario.actorOf(phone.cookie);
  const oldPassword = yield* scenario.signIn("ada@example.com", firstPassword);

  expect({ status: refused.status, code: codeOf(refused), phoneNow, oldPassword: oldPassword.status }).toStrictEqual({
    status: 400,
    code: "INVALID_PASSWORD",
    phoneNow: userId,
    oldPassword: 200,
  });
});

/** A reset through the mailed link ends every session, and the link works once. */
export const resetEndsEverySession = Effect.gen(function* () {
  const scenario = yield* harness;
  yield* scenario.signUp("ada@example.com");
  const laptop = yield* scenario.signIn("ada@example.com", firstPassword);
  const phone = yield* scenario.signIn("ada@example.com", firstPassword);

  const { requested, link, token, reset } = yield* resetThroughLink(scenario, "ada@example.com", secondPassword);

  const laptopNow = yield* scenario.actorOf(laptop.cookie);
  const phoneNow = yield* scenario.actorOf(phone.cookie);
  const oldPassword = yield* scenario.signIn("ada@example.com", firstPassword);
  const newPassword = yield* scenario.signIn("ada@example.com", secondPassword);
  const reused = yield* scenario.post("/reset-password", { token, newPassword: "a third password" });

  expect({
    requested: requested.status,
    to: link.email,
    link: withTokenMarked(link, token),
    reset: reset.status,
    laptopNow,
    phoneNow,
    oldPassword: oldPassword.status,
    newPassword: newPassword.status,
    reused: { status: reused.status, code: codeOf(reused) },
  }).toStrictEqual({
    requested: 200,
    to: "ada@example.com",
    // The www-app's page, with the token in the query and nowhere in the path.
    link: `${origin}/reset-password?token=<token>`,
    reset: 200,
    laptopNow: null,
    phoneNow: null,
    oldPassword: 401,
    newPassword: 200,
    reused: { status: 400, code: "INVALID_TOKEN" },
  });
});

/** An expired link resets nothing and ends no other link: one requested after it still works. */
export const resetRefusesExpiredLink = Effect.gen(function* () {
  const scenario = yield* harness;
  yield* scenario.signUp("ada@example.com");

  const expired = yield* requestLink(scenario, "ada@example.com");
  yield* scenario.expireResetTokens;
  const live = yield* requestLink(scenario, "ada@example.com");

  const refused = yield* scenario.post("/reset-password", { token: expired.token, newPassword: secondPassword });
  const oldPassword = yield* scenario.signIn("ada@example.com", firstPassword);
  const reset = yield* scenario.post("/reset-password", { token: live.token, newPassword: secondPassword });

  expect({ refused: codeOf(refused), oldPassword: oldPassword.status, reset: reset.status }).toStrictEqual({
    refused: "INVALID_TOKEN",
    oldPassword: 200,
    reset: 200,
  });
});

/**
 * A second request leaves the first link live; the reset through either ends the other. Another user's link still
 * resets their password afterwards.
 */
export const resetEndsEarlierLinks = Effect.gen(function* () {
  const scenario = yield* harness;
  yield* scenario.signUp("ada@example.com");
  const graceId = yield* scenario.signUp("grace@example.com");

  const first = yield* requestLink(scenario, "ada@example.com");
  const second = yield* requestLink(scenario, "ada@example.com");
  const grace = yield* requestLink(scenario, "grace@example.com");
  const pending = yield* scenario.resetRows();

  const reset = yield* scenario.post("/reset-password", { token: first.token, newPassword: secondPassword });
  const other = yield* scenario.post("/reset-password", { token: second.token, newPassword: "a third password" });
  const left = yield* scenario.resetRows();
  const newPassword = yield* scenario.signIn("ada@example.com", secondPassword);
  const graceLeft = yield* scenario.resetRows(graceId);
  const graceReset = yield* scenario.post("/reset-password", { token: grace.token, newPassword: secondPassword });
  const graceSignIn = yield* scenario.signIn("grace@example.com", secondPassword);

  expect({
    pending,
    reset: reset.status,
    other: { status: other.status, code: codeOf(other) },
    left,
    newPassword: newPassword.status,
    graceLeft,
    graceReset: graceReset.status,
    graceSignIn: graceSignIn.status,
  }).toStrictEqual({
    pending: 3,
    reset: 200,
    other: { status: 400, code: "INVALID_TOKEN" },
    left: 1,
    newPassword: 200,
    graceLeft: 1,
    graceReset: 200,
    graceSignIn: 200,
  });
});

/**
 * A change with the right current password ends every reset link mailed before it, before Better Auth runs it, so
 * one Better Auth then refuses for a short new password has ended them too. A wrong current password ends none.
 * Another user's link still resets their password afterwards.
 */
export const changeEndsResetLinks = Effect.gen(function* () {
  const scenario = yield* harness;
  const adaId = yield* scenario.signUp("ada@example.com");
  const graceId = yield* scenario.signUp("grace@example.com");
  const laptop = yield* scenario.signIn("ada@example.com", firstPassword);
  const grace = yield* requestLink(scenario, "grace@example.com");
  yield* requestLink(scenario, "ada@example.com");

  const refused = yield* scenario.post(
    "/change-password",
    { currentPassword: "not the password", newPassword: secondPassword },
    laptop.cookie,
  );

  const afterRefused = yield* scenario.resetRows(adaId);

  const short = yield* scenario.post(
    "/change-password",
    { currentPassword: firstPassword, newPassword: "short" },
    laptop.cookie,
  );

  const afterShort = yield* scenario.resetRows(adaId);
  const { token } = yield* requestLink(scenario, "ada@example.com");

  const changed = yield* scenario.post(
    "/change-password",
    { currentPassword: firstPassword, newPassword: secondPassword },
    laptop.cookie,
  );

  const afterChanged = yield* scenario.resetRows(adaId);
  const reset = yield* scenario.post("/reset-password", { token, newPassword: "a third password" });
  const changedPassword = yield* scenario.signIn("ada@example.com", secondPassword);
  const graceLeft = yield* scenario.resetRows(graceId);
  const graceReset = yield* scenario.post("/reset-password", { token: grace.token, newPassword: secondPassword });
  const graceSignIn = yield* scenario.signIn("grace@example.com", secondPassword);

  expect({
    refused: { status: refused.status, code: codeOf(refused) },
    afterRefused,
    short: { status: short.status, code: codeOf(short) },
    afterShort,
    changed: changed.status,
    afterChanged,
    reset: { status: reset.status, code: codeOf(reset) },
    changedPassword: changedPassword.status,
    graceLeft,
    graceReset: graceReset.status,
    graceSignIn: graceSignIn.status,
  }).toStrictEqual({
    refused: { status: 400, code: "INVALID_PASSWORD" },
    afterRefused: 1,
    short: { status: 400, code: "PASSWORD_TOO_SHORT" },
    afterShort: 0,
    changed: 200,
    afterChanged: 0,
    reset: { status: 400, code: "INVALID_TOKEN" },
    changedPassword: 200,
    graceLeft: 1,
    graceReset: 200,
    graceSignIn: 200,
  });
});

/**
 * Someone holding the session cookie but not the password ends none of the user's reset links, whatever the body,
 * so the owner's link still resets the password and signs that session out. Each refusal is Better Auth's own.
 */
export const changeWithoutPasswordKeepsResetLinks = Effect.gen(function* () {
  const scenario = yield* harness;
  const userId = yield* scenario.signUp("ada@example.com");
  const stolen = yield* scenario.signIn("ada@example.com", firstPassword);
  const { token } = yield* requestLink(scenario, "ada@example.com");

  const attempts = yield* Effect.forEach(
    [
      {},
      { newPassword: secondPassword },
      { currentPassword: 5, newPassword: secondPassword },
      { currentPassword: "not the password", newPassword: secondPassword },
    ],
    (body) => scenario.post("/change-password", body, stolen.cookie),
    { concurrency: 1 },
  );

  const signedOut = yield* scenario.post(
    "/change-password",
    { currentPassword: "not the password", newPassword: secondPassword },
    "",
  );

  const pending = yield* scenario.resetRows(userId);
  const stolenBefore = yield* scenario.actorOf(stolen.cookie);
  const reset = yield* scenario.post("/reset-password", { token, newPassword: secondPassword });
  const stolenAfter = yield* scenario.actorOf(stolen.cookie);

  expect({
    attempts: Array.map(attempts, ({ status, text }) => ({ status, text })),
    signedOut: { status: signedOut.status, text: signedOut.text },
    pending,
    stolenBefore,
    reset: reset.status,
    stolenAfter,
  }).toStrictEqual({
    attempts: [
      {
        status: 400,
        text: '{"message":"[body.newPassword] Invalid input: expected string, received undefined; [body.currentPassword] Invalid input: expected string, received undefined","code":"VALIDATION_ERROR"}',
      },
      {
        status: 400,
        text: '{"message":"[body.currentPassword] Invalid input: expected string, received undefined","code":"VALIDATION_ERROR"}',
      },
      {
        status: 400,
        text: '{"message":"[body.currentPassword] Invalid input: expected string, received number","code":"VALIDATION_ERROR"}',
      },
      { status: 400, text: '{"message":"Invalid password","code":"INVALID_PASSWORD"}' },
    ],
    signedOut: { status: 401, text: '{"message":"Unauthorized","code":"UNAUTHORIZED"}' },
    pending: 1,
    stolenBefore: userId,
    reset: 200,
    stolenAfter: null,
  });
});

/**
 * A change whose session read fails is refused as unauthorised, as Better Auth's own middleware refuses it, rather
 * than run with the user's reset links still live.
 */
export const changeRefusedWhenSessionReadFails = Effect.gen(function* () {
  const scenario = yield* harness;
  const userId = yield* scenario.signUp("ada@example.com");
  const laptop = yield* scenario.signIn("ada@example.com", firstPassword);
  const phone = yield* scenario.signIn("ada@example.com", firstPassword);
  yield* requestLink(scenario, "ada@example.com");

  yield* scenario.failNextSessionRead;

  const refused = yield* scenario.post(
    "/change-password",
    { currentPassword: firstPassword, newPassword: secondPassword },
    laptop.cookie,
  );

  const pending = yield* scenario.resetRows(userId);
  const phoneNow = yield* scenario.actorOf(phone.cookie);
  const oldPassword = yield* scenario.signIn("ada@example.com", firstPassword);

  expect({
    refused: { status: refused.status, code: codeOf(refused) },
    pending,
    phoneNow,
    oldPassword: oldPassword.status,
  }).toStrictEqual({
    refused: { status: 401, code: "UNAUTHORIZED" },
    pending: 1,
    phoneNow: userId,
    oldPassword: 200,
  });
});

/** A signed-in account with no password gets Better Auth's own answer, and its sign-in is left as it was. */
export const changeWithoutCredentialAccount = Effect.gen(function* () {
  const scenario = yield* harness;
  const signedIn = yield* scenario.signInByLink("grace@example.com");

  const refused = yield* scenario.post(
    "/change-password",
    { currentPassword: firstPassword, newPassword: secondPassword },
    signedIn.cookie,
  );

  const stillSignedIn = yield* scenario.actorOf(signedIn.cookie);
  const grace = yield* scenario.credentialsOf("grace@example.com");

  expect({
    signedIn: signedIn.status,
    refused: { status: refused.status, code: codeOf(refused) },
    stillSignedIn: stillSignedIn !== null,
    grace,
  }).toStrictEqual({
    signedIn: 302,
    refused: { status: 400, code: "CREDENTIAL_ACCOUNT_NOT_FOUND" },
    stillSignedIn: true,
    grace: { emailVerified: true, accounts: [] },
  });
});

/**
 * A change whose link delete fails changes nothing: the password, every session and the link stay as they were, so
 * the page's "could not change your password" is true. A second try changes it.
 */
export const changeRefusedWhenLinkDeleteFails = Effect.gen(function* () {
  const scenario = yield* harness;
  const userId = yield* scenario.signUp("ada@example.com");
  const laptop = yield* scenario.signIn("ada@example.com", firstPassword);
  const phone = yield* scenario.signIn("ada@example.com", firstPassword);
  yield* requestLink(scenario, "ada@example.com");

  yield* scenario.failNextLinkDelete;

  const change = { currentPassword: firstPassword, newPassword: secondPassword };
  const failed = yield* Effect.exit(scenario.post("/change-password", change, laptop.cookie));

  const laptopNow = yield* scenario.actorOf(laptop.cookie);
  const phoneNow = yield* scenario.actorOf(phone.cookie);
  const pending = yield* scenario.resetRows(userId);
  const oldPassword = yield* scenario.signIn("ada@example.com", firstPassword);
  const retried = yield* scenario.post("/change-password", change, laptop.cookie);

  expect({
    defect: defectOf(failed),
    laptopNow,
    phoneNow,
    pending,
    oldPassword: oldPassword.status,
    retried: retried.status,
  }).toStrictEqual({
    // The planted delete dies here; the auth Worker answers that defect with an empty 500 (`src/auth/worker.ts:88-94`).
    defect: Option.some("connection terminated"),
    laptopNow: userId,
    phoneNow: userId,
    pending: 1,
    oldPassword: 200,
    retried: 200,
  });
});

/**
 * A reset whose password write fails, the last of its three steps, rolls back whole: the presented link is live, the
 * laptop still signed in and the old password still works, so a retry with the same link resets the password. The
 * user's earlier link stays deleted, because `guardAuthWrites` deletes it before Better Auth's transaction begins.
 */
export const resetWhosePasswordWriteFails = Effect.gen(function* () {
  const scenario = yield* harness;
  const userId = yield* scenario.signUp("ada@example.com");
  const laptop = yield* scenario.signIn("ada@example.com", firstPassword);
  const earlier = yield* requestLink(scenario, "ada@example.com");
  const { token } = yield* requestLink(scenario, "ada@example.com");

  yield* scenario.failNextPasswordWrite;

  const failed = yield* Effect.exit(scenario.post("/reset-password", { token, newPassword: secondPassword }));

  const pending = yield* scenario.resetRows(userId);
  const otherLinks = yield* scenario.linkRows(earlier.token);
  const laptopNow = yield* scenario.actorOf(laptop.cookie);
  const oldPassword = yield* scenario.signIn("ada@example.com", firstPassword);
  const newPassword = yield* scenario.signIn("ada@example.com", secondPassword);
  const retried = yield* scenario.post("/reset-password", { token, newPassword: secondPassword });

  expect({
    defect: defectOf(failed),
    pending,
    otherLinks,
    laptopSignedIn: laptopNow === userId,
    oldPassword: oldPassword.status,
    newPassword: newPassword.status,
    retried: { status: retried.status, code: codeOf(retried) },
  }).toStrictEqual({
    defect: Option.some("connection terminated"),
    pending: 1,
    otherLinks: 0,
    laptopSignedIn: true,
    oldPassword: 200,
    newPassword: 401,
    retried: { status: 200, code: undefined },
  });
});

/**
 * A sign-up whose account write fails, after `createUser`, rolls back whole: no user holds the address, so a retried
 * sign-up creates the account with its password and mails its verification link, rather than answer the generic
 * duplicate for a user who can never get a password.
 */
export const signUpWhoseAccountWriteFails = Effect.gen(function* () {
  const scenario = yield* harness;
  const signUp = { email: "ada@example.com", password: firstPassword, name: "Ada" };

  yield* scenario.failNextAccountLink;

  const failed = yield* Effect.exit(scenario.post("/sign-up/email", signUp));

  const stored = yield* scenario.credentialsOf("ada@example.com");
  const mailedBefore = yield* scenario.verificationCount;
  const retried = yield* scenario.post("/sign-up/email", signUp);
  const mailedAfter = yield* scenario.verificationCount;
  const storedAfter = yield* scenario.credentialsOf("ada@example.com");

  expect({
    defect: defectOf(failed),
    stored,
    mailedBefore,
    retried: retried.status,
    mailedAfter,
    storedAfter,
  }).toStrictEqual({
    defect: Option.some("connection terminated"),
    stored: null,
    mailedBefore: 0,
    retried: 200,
    mailedAfter: 1,
    storedAfter: { emailVerified: false, accounts: ["credential"] },
  });
});

/**
 * A change whose new session fails, the last of its three steps, rolls back whole: the old password signs in, the new
 * one is refused and the laptop session is live, so a retry from it changes the password. The user's reset link stays
 * deleted, because `guardAuthWrites` deletes it before Better Auth's transaction begins.
 */
export const changeWhoseSessionCreateFails = Effect.gen(function* () {
  const scenario = yield* harness;
  const userId = yield* scenario.signUp("ada@example.com");
  const laptop = yield* scenario.signIn("ada@example.com", firstPassword);
  yield* requestLink(scenario, "ada@example.com");

  yield* scenario.failNextSessionCreate;

  const change = { currentPassword: firstPassword, newPassword: secondPassword };
  const failed = yield* Effect.exit(scenario.post("/change-password", change, laptop.cookie));

  const pending = yield* scenario.resetRows(userId);
  const laptopNow = yield* scenario.actorOf(laptop.cookie);
  const oldPassword = yield* scenario.signIn("ada@example.com", firstPassword);
  const newPassword = yield* scenario.signIn("ada@example.com", secondPassword);
  const retried = yield* scenario.post("/change-password", change, laptop.cookie);

  expect({
    defect: defectOf(failed),
    pending,
    laptopSignedIn: laptopNow === userId,
    oldPassword: oldPassword.status,
    newPassword: newPassword.status,
    retried: retried.status,
  }).toStrictEqual({
    defect: Option.some("connection terminated"),
    pending: 0,
    laptopSignedIn: true,
    oldPassword: 200,
    newPassword: 401,
    retried: 200,
  });
});

/**
 * The token reaches no log line on the auth Worker's side: not on the request, the reset, a refused reuse or a
 * refused short password.
 */
export const resetLogsNoToken = Effect.gen(function* () {
  const { result, lines } = yield* withLogLines(
    Effect.gen(function* () {
      const scenario = yield* harness;
      yield* scenario.signUp("ada@example.com");

      const { token } = yield* requestLink(scenario, "ada@example.com");
      const short = yield* scenario.post("/reset-password", { token, newPassword: "short" });
      const reset = yield* scenario.post("/reset-password", { token, newPassword: secondPassword });
      const reused = yield* scenario.post("/reset-password", { token, newPassword: "a third password" });

      return { token, answers: Array.map([short, reset, reused], ({ status }) => status) };
    }),
  );

  expect({
    answers: result.answers,
    lines,
    holdsToken: Array.some(lines, String.includes(result.token)),
  }).toStrictEqual({
    answers: [400, 200, 400],
    lines: ['level=WARN message="Password is too short"'],
    holdsToken: false,
  });
});

/**
 * An address with a password, one without an account and one whose account has no password get the same answer and
 * the same log lines; only the first gets mail.
 */
export const resetRequestRevealsNothing = Effect.gen(function* () {
  const { result, lines } = yield* withLogLines(
    Effect.gen(function* () {
      const scenario = yield* harness;
      yield* scenario.signUp("ada@example.com");
      yield* scenario.createPasswordless("grace@example.com");

      const answers = yield* Effect.forEach(
        ["ada@example.com", "nobody@example.com", "grace@example.com"],
        (email) => scenario.post("/request-password-reset", { email }),
        { concurrency: 1 },
      );

      const mailed = yield* scenario.nextMail;
      const unsent = yield* scenario.mailCount;
      const grace = yield* scenario.credentialsOf("grace@example.com");

      return { answers, mailed: mailed.email, unsent, grace };
    }),
  );

  const [held, ...others] = result.answers;

  expect({
    held: { status: held?.status, text: held?.text, type: held?.type, cookie: held?.cookie },
    sameAsHeld: Array.map(
      others,
      (other) =>
        other.status === held?.status &&
        other.text === held.text &&
        other.type === held.type &&
        other.cookie === held.cookie,
    ),
    mailed: result.mailed,
    unsent: result.unsent,
    grace: result.grace,
    lines,
  }).toStrictEqual({
    held: {
      status: 200,
      text: '{"status":true,"message":"If this email exists in our system, check your email for the reset link"}',
      type: "application/json",
      cookie: "",
    },
    sameAsHeld: [true, true],
    mailed: "ada@example.com",
    unsent: 0,
    grace: { emailVerified: true, accounts: [] },
    lines: [],
  });
});

/** Better Auth leaves `emailVerified` as it was, so an unverified sign-up still verifies before it signs in. */
export const resetKeepsUnverified = Effect.gen(function* () {
  const scenario = yield* harness;
  yield* scenario.signUp("ada@example.com", { verified: false });

  const { reset } = yield* resetThroughLink(scenario, "ada@example.com", secondPassword);
  const signIn = yield* scenario.signIn("ada@example.com", secondPassword);
  const stored = yield* scenario.credentialsOf("ada@example.com");

  expect({ reset: reset.status, signIn: { status: signIn.status, code: codeOf(signIn) }, stored }).toStrictEqual({
    reset: 200,
    signIn: { status: 403, code: "EMAIL_NOT_VERIFIED" },
    stored: { emailVerified: false, accounts: ["credential"] },
  });
});

/** A link mailed before `DeleteAuthUser` resets nothing after it, and creates no account; its row expires. */
export const resetAfterDeletion = Effect.gen(function* () {
  const scenario = yield* harness;
  const userId = yield* scenario.signUp("ada@example.com");

  const { token } = yield* requestLink(scenario, "ada@example.com");
  const deleted = yield* scenario.deleteAuthUser(userId);

  const reset = yield* scenario.post("/reset-password", { token, newPassword: secondPassword });
  const stored = yield* scenario.credentialsOf("ada@example.com");
  const rows = yield* scenario.resetRows();

  expect({ deleted, reset: { status: reset.status, code: codeOf(reset) }, stored, rows }).toStrictEqual({
    deleted: AccountDeleted.make({}),
    reset: { status: 400, code: "USER_NOT_FOUND" },
    stored: null,
    rows: 1,
  });
});
