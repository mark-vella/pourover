/* oxlint-disable effecttsgo/async-function -- the Better Auth adapter, internalAdapter and mail hook fakes here implement interfaces that return Promises */
import * as Alchemy from "alchemy";
import { APIError } from "better-auth";
import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Function from "effect/Function";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as References from "effect/References";
import * as Rpc from "effect/rpc/Rpc";
import type * as RpcClientError from "effect/rpc/RpcClientError";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as String from "effect/String";
import * as Tracer from "effect/Tracer";

import { BetterAuth, BetterAuthApiError, Memory } from "@alchemy.run/better-auth";
import { assert, describe, expect, it } from "@effect/vitest";

import { makeAuthOptions } from "@pourover/auth/AuthOptions";
import {
  AccountDeleted,
  AccountNotDeletable,
  AccountNotOnboardable,
  AccountUpdateFailed,
  AccountWriteRefused,
  AccountWriteRpcs,
  AuthRpcs,
  AuthUserLookupFailed,
  AuthUserMissing,
  AuthUserTarget,
  ContactLookupFailed,
  ContactNotFound,
  SessionLookupFailed,
} from "@pourover/auth/AuthRpcs";
import type { Actor } from "@pourover/auth/Identity";
import { EmailAddress } from "@pourover/mail";

import {
  type AuthUserDeletion,
  type BetterAuthInstance,
  type FoundSession,
  type GetSession,
  type MagicLinkDeletion,
  type OnboardingUpdate,
  type SessionQuery,
  loadActor,
  serveAuthRpcs,
} from "../../src/auth/Session.ts";
import {
  type CloudflareNativeRpcStubCall,
  makeCloudflareNativeRpcClient,
} from "../../src/rpc/CloudflareNativeRpcClient.ts";
import type { CloudflareNativeRpcHandler } from "../../src/rpc/CloudflareNativeRpcHandler.ts";
import { withLogLines } from "../support/withLogLines.ts";

const cookie = "__Secure-better-auth.session_token=s3ss10n.sig; theme=dark";

const signedInAt = DateTime.toDate(DateTime.makeUnsafe("2026-11-10T09:00:00.000Z"));

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const sessionOf =
  (user: FoundSession["user"], session: FoundSession["session"] = { createdAt: signedInAt }): GetSession<never> =>
  () =>
    Effect.succeed({ user, session });

const failingWith =
  (error: APIError): GetSession<never> =>
  () =>
    Effect.fail(BetterAuthApiError.fromAPIError(error));

const lookupFailure = Effect.fnUntraced(function* (getSession: GetSession<never>) {
  const error = yield* Effect.flip(loadActor(getSession, cookie));

  assert.instanceOf(error, SessionLookupFailed);
});

describe("loadActor", () => {
  it.effect("returns the actor of a session with a known role", () =>
    Effect.gen(function* () {
      const actor = yield* loadActor(sessionOf({ id: "user_ada", role: "superadmin", status: "onboarded" }), cookie);

      expect(actor).toStrictEqual({
        userId: "user_ada",
        role: "superadmin",
        status: "onboarded",
        sessionStartedAt: DateTime.makeUnsafe("2026-11-10T09:00:00Z"),
      });
    }),
  );

  it.effect("leaves out when an impersonated session started, so it never counts as a fresh sign-in", () =>
    Effect.gen(function* () {
      const actor = yield* loadActor(
        sessionOf(
          { id: "user_ada", role: "client", status: "created" },
          { createdAt: signedInAt, impersonatedBy: "user_owner" },
        ),
        cookie,
      );

      expect(actor).toStrictEqual({ userId: "user_ada", role: "client", status: "created" });
    }),
  );

  it.effect("fails with SessionLookupFailed when the session's start is not a valid date", () =>
    lookupFailure(
      // oxlint-disable-next-line effecttsgo/global-date -- the Better Auth session's createdAt must be an invalid Date, which DateTime cannot represent
      sessionOf({ id: "user_ada", role: "client", status: "created" }, { createdAt: new Date("never") }),
    ),
  );

  it.effect("returns null when Better Auth finds no session", () =>
    Effect.gen(function* () {
      const actor = yield* loadActor(() => Effect.succeed(null), cookie);

      expect(actor).toBeNull();
    }),
  );

  it.effect("returns null when Better Auth answers 401", () =>
    Effect.gen(function* () {
      const actor = yield* loadActor(failingWith(new APIError("UNAUTHORIZED")), cookie);

      expect(actor).toBeNull();
    }),
  );

  it.effect("fails with SessionLookupFailed when Better Auth answers with another error", () =>
    lookupFailure(failingWith(new APIError("INTERNAL_SERVER_ERROR"))),
  );

  it.effect("fails with SessionLookupFailed when the user has no role", () =>
    lookupFailure(sessionOf({ id: "user_ada", role: null, status: "created" })),
  );

  it.effect("fails with SessionLookupFailed when the user has an unknown role", () =>
    lookupFailure(sessionOf({ id: "user_ada", role: "admin", status: "created" })),
  );

  it.effect("fails with SessionLookupFailed when the user has no account status", () =>
    lookupFailure(sessionOf({ id: "user_ada", role: "client" })),
  );

  it.effect("fails with SessionLookupFailed when the user has an unknown account status", () =>
    lookupFailure(sessionOf({ id: "user_ada", role: "client", status: "disabled" })),
  );

  it.effect("asks Better Auth with only the cookie header, bypassing the cookie cache and refresh", () =>
    Effect.gen(function* () {
      const queries: globalThis.Array<SessionQuery> = [];

      yield* loadActor((query) => {
        queries.push(query);

        return Effect.succeed(null);
      }, cookie);

      expect(Array.map(queries, ({ headers, query }) => ({ headers: [...headers], query }))).toStrictEqual([
        {
          headers: [["cookie", cookie]],
          query: { disableCookieCache: true, disableRefresh: true },
        },
      ]);
    }),
  );
});

const accountWriteKey = Redacted.make("5d0c9e1f7a3b48e2b6c1d9f04a7e3b2c8f6d1a0e9b4c7f2a5e8d3b6c9f0a1e4d");

const configuredKey = Option.some(accountWriteKey);

const InvocationUser = Context.Reference<string | null>("InvocationUser", { defaultValue: () => null });

const sessionOfInvocation: GetSession<never> = () =>
  Effect.map(InvocationUser, (id) =>
    id === null ? null : { user: { id, role: "client", status: "created" }, session: { createdAt: signedInAt } },
  );

const cloudflareRpcStub =
  (serverCall: CloudflareNativeRpcHandler, calleeContext: Context.Context<never>): CloudflareNativeRpcStubCall =>
  (request) =>
    serverCall(structuredClone(request)).pipe(
      Effect.updateContext((_callerContext: Context.Context<never>) => calleeContext),
      Effect.map((batch) => structuredClone(batch)),
    );

describe("GetActor over the native transport", () => {
  it.effect("resolves the session in the context of the native call invocation", () =>
    Effect.gen(function* () {
      const serverCall = yield* serveAuthRpcs(
        {
          api: { getSession: sessionOfInvocation },
          auth: Effect.die("GetActor never opens the Better Auth instance"),
        },
        configuredKey,
      );

      const context = yield* Effect.context();
      const invocationContext = Context.add(context, InvocationUser, "user_ada");
      const client = yield* makeCloudflareNativeRpcClient(AuthRpcs, cloudflareRpcStub(serverCall, invocationContext));

      const actor = yield* client.GetActor({ cookie });

      expect(actor).toStrictEqual({
        userId: "user_ada",
        role: "client",
        status: "created",
        sessionStartedAt: DateTime.makeUnsafe("2026-11-10T09:00:00Z"),
      });
    }),
  );
});

const cookieSentinel = "pourover-cookie-sentinel";

describe("GetActor with a cookie no HTTP header can carry", () => {
  it.effect("answers no actor over the native transport, without reading the session or echoing the cookie", () =>
    Effect.gen(function* () {
      const reads: globalThis.Array<SessionQuery> = [];

      const serverCall = yield* serveAuthRpcs(
        {
          api: {
            getSession: (query) =>
              Effect.sync(() => {
                reads.push(query);

                return {
                  user: { id: "user_ada", role: "client", status: "created" },
                  session: { createdAt: signedInAt },
                };
              }),
          },
          auth: Effect.die("GetActor never opens the Better Auth instance"),
        },
        configuredKey,
      );

      const cookies = {
        valid: `better-auth.session_token=${cookieSentinel}.sig`,
        "CR LF": `better-auth.session_token=${cookieSentinel}\r\nx-injected: 1`,
        NUL: `better-auth.session_token=${cookieSentinel}\u0000x`,
        "non-ByteString": `better-auth.session_token=${cookieSentinel}\u2603`,
      };

      const answers = yield* Effect.forEach(
        Record.toEntries(cookies),
        ([name, presented], index) =>
          withLogLines(
            serverCall({
              // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- this message is built by hand on purpose: a binding holder needs no typed client to send it.
              _tag: "Request",
              id: `${index}`,
              tag: "GetActor",
              headers: [],
              payload: { cookie: presented },
            }),
          ).pipe(
            Effect.flatMap(
              Effect.fnUntraced(function* ({ result, lines }) {
                const encoded = yield* encodeJson(result).pipe(Effect.orDie);

                return [
                  name,
                  {
                    encoded: String.replace(cookieSentinel, "<sentinel>")(encoded),
                    lines,
                    leaked:
                      name !== "valid" &&
                      (String.includes(cookieSentinel)(encoded) ||
                        Function.pipe(lines, Array.join("\n"), String.includes(cookieSentinel))),
                  },
                ] as const;
              }),
            ),
          ),
        { concurrency: 1 },
      );

      const noActor = (id: string) => ({
        encoded: `[{"_tag":"Exit","requestId":"${id}","exit":{"_tag":"Success","value":null}}]`,
        lines: [],
        leaked: false,
      });

      expect({ answers: Record.fromEntries(answers), reads: reads.length }).toStrictEqual({
        answers: {
          valid: {
            encoded:
              '[{"_tag":"Exit","requestId":"0","exit":{"_tag":"Success","value":{"userId":"user_ada","role":"client","status":"created","sessionStartedAt":"2026-11-10T09:00:00.000Z"}}}]',
            lines: [],
            leaked: false,
          },
          "CR LF": noActor("1"),
          NUL: noActor("2"),
          "non-ByteString": noActor("3"),
        },
        reads: 1,
      });
    }),
  );
});

const hostileEmail = "ada@example.com";

const hostileToken = "Xq3vT9pLm2Rk8sWz4yHb6nJc1fGd5aEu";

const hostileUserId = "user_ada_7f3c";

const hostileError = () => new Error(`update failed for ${hostileEmail} with session token ${hostileToken}`);

type OpenedAuth = Effect.Success<BetterAuthInstance<never>["auth"]>;

const failedAccountUpdate = Effect.fnUntraced(function* (open: () => OpenedAuth) {
  const lines: globalThis.Array<string> = [];
  const spans: globalThis.Array<Tracer.NativeSpan> = [];

  const capture = Logger.map(Logger.formatLogFmt, (line) => {
    lines.push(
      Function.pipe(
        line,
        String.replace(/timestamp=\S+ /, ""),
        String.replace(/fiber=#\d+ /, ""),
        String.replace(/ markOnboarded=\d+ms/, ""),
      ),
    );
  });

  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);

      return span;
    },
  });

  const error = yield* Effect.gen(function* () {
    const serverCall = yield* serveAuthRpcs(
      {
        api: { getSession: () => Effect.die("MarkOnboarded never reads a session") },
        auth: Effect.sync(open),
      },
      configuredKey,
    );

    const context = yield* Effect.context();
    const client = yield* makeCloudflareNativeRpcClient(AccountWriteRpcs, cloudflareRpcStub(serverCall, context));

    return yield* Effect.flip(client.MarkOnboarded({ userId: hostileUserId, accountWriteKey }));
  }).pipe(
    Effect.provideService(Logger.CurrentLoggers, new Set([capture])),
    Effect.provideService(References.MinimumLogLevel, "All"),
    Effect.provideService(Tracer.Tracer, tracer),
  );

  const markOnboardedSpan = Array.findFirst(spans, (span) => span.name === "markOnboarded");

  const attributes = Record.fromEntries(
    Option.match(markOnboardedSpan, { onNone: () => [], onSome: (span) => span.attributes }),
  );

  const output = yield* encodeJson([lines, attributes]).pipe(Effect.orDie);

  assert.instanceOf(error, AccountUpdateFailed);
  expect(output).not.toContain(hostileEmail);
  expect(output).not.toContain(hostileToken);
  expect(output).not.toContain(hostileUserId);
  expect(output).not.toContain(Redacted.value(accountWriteKey));

  return { lines, attributes };
});

const updatingWith =
  (
    update: () => Promise<object | null>,
    findUserById: () => Promise<{ readonly id: string } | null> = () => Promise.resolve({ id: hostileUserId }),
  ) =>
  (): OpenedAuth => ({
    $context: Promise.resolve({
      adapter: {
        update,
        findMany: () => Promise.reject(new Error("MarkOnboarded never searches")),
        deleteMany: () => Promise.reject(new Error("MarkOnboarded never deletes")),
      },
      internalAdapter: {
        findUserById,
        findUserByEmail: () => Promise.reject(new Error("MarkOnboarded never reads by email")),
      },
    }),
  });

describe("MarkOnboarded failure diagnostics", () => {
  it.effect("classifies a Better Auth context that fails to open, with its cause redacted", () =>
    Effect.gen(function* () {
      const failure = yield* failedAccountUpdate(() => ({ $context: Promise.reject(hostileError()) }));

      expect(failure).toStrictEqual({
        lines: [
          'level=ERROR message="Account update failed" message=<redacted> operation=MarkOnboarded stage=context error=Error',
        ],
        attributes: { "auth.operation": "MarkOnboarded", "auth.failure.stage": "context" },
      });
    }),
  );

  it.effect("classifies a rejected write, with its cause redacted", () =>
    Effect.gen(function* () {
      const failure = yield* failedAccountUpdate(updatingWith(() => Promise.reject(hostileError())));

      expect(failure).toStrictEqual({
        lines: [
          'level=ERROR message="Account update failed" message=<redacted> operation=MarkOnboarded stage=write error=Error',
        ],
        attributes: { "auth.operation": "MarkOnboarded", "auth.failure.stage": "write" },
      });
    }),
  );

  it.effect("classifies a rejected read after a write that matched no user, with its cause redacted", () =>
    Effect.gen(function* () {
      const failure = yield* failedAccountUpdate(
        updatingWith(
          () => Promise.resolve(null),
          () => Promise.reject(hostileError()),
        ),
      );

      expect(failure).toStrictEqual({
        lines: [
          'level=ERROR message="Account update failed" message=<redacted> operation=MarkOnboarded stage=read error=Error',
        ],
        attributes: { "auth.operation": "MarkOnboarded", "auth.failure.stage": "read" },
      });
    }),
  );

  it.effect("classifies a write that returns a user without the onboarded status, with the row redacted", () =>
    Effect.gen(function* () {
      const failure = yield* failedAccountUpdate(
        updatingWith(() =>
          Promise.resolve({ id: hostileUserId, email: hostileEmail, status: `created ${hostileToken}` }),
        ),
      );

      expect(failure).toStrictEqual({
        lines: [
          'level=ERROR message="Account update failed" message=<redacted> operation=MarkOnboarded stage=result error=SchemaError',
        ],
        attributes: { "auth.operation": "MarkOnboarded", "auth.failure.stage": "result" },
      });
    }),
  );
});

type AccountWriteAttempt = (
  stub: CloudflareNativeRpcStubCall,
) => Effect.Effect<
  unknown,
  | AccountUpdateFailed
  | AccountWriteRefused
  | AccountNotOnboardable
  | AccountNotDeletable
  | RpcClientError.RpcClientError,
  Scope.Scope
>;

const attemptAccountWrite = Effect.fnUntraced(function* (
  expectedKey: Option.Option<Redacted.Redacted>,
  attempt: AccountWriteAttempt,
) {
  const writes: globalThis.Array<string> = [];

  const { result: exit, lines } = yield* withLogLines(
    Effect.gen(function* () {
      const serverCall = yield* serveAuthRpcs(
        {
          api: { getSession: () => Effect.die("MarkOnboarded never reads a session") },
          auth: Effect.succeed({
            $context: Promise.resolve({
              adapter: {
                update: async ({ where: [{ value: userId }], update }: OnboardingUpdate) => {
                  writes.push(userId);

                  return { id: userId, ...update };
                },
                findMany: async () => [],
                deleteMany: async (query: AuthUserDeletion | MagicLinkDeletion) => {
                  if (query.model === "user") {
                    writes.push(query.where[0].value);
                  } else {
                    writes.push(...query.where[0].value);
                  }

                  return 1;
                },
              },
              internalAdapter: {
                findUserById: async (userId: string) => ({ id: userId, email: "ada@example.com", role: "client" }),
                findUserByEmail: () => Promise.reject(new Error("An account write never reads by email")),
              },
            }),
          }),
        },
        expectedKey,
      );

      const context = yield* Effect.context();

      return yield* Effect.exit(attempt(cloudflareRpcStub(serverCall, context)));
    }),
  );

  return { exit, writes, lines };
});

const markOnboardedWith =
  (presentedKey: Redacted.Redacted): AccountWriteAttempt =>
  (stub) =>
    Effect.flatMap(makeCloudflareNativeRpcClient(AccountWriteRpcs, stub), (client) =>
      client.MarkOnboarded({ userId: "user-ada", accountWriteKey: presentedKey }),
    );

// The contract before the account write key: what a caller without the key can send.
const KeylessMarkOnboarded = RpcGroup.make(
  Rpc.make("MarkOnboarded", {
    payload: { userId: Schema.NonEmptyString },
    success: Schema.Void,
    error: Schema.Union([AccountUpdateFailed, AccountWriteRefused]),
  }),
);

const failureOf = <A, E>(exit: Exit.Exit<A, E>) => Exit.findErrorOption(exit);

describe("MarkOnboarded authorization", () => {
  it.effect("writes when the caller presents the account write key", () =>
    Effect.gen(function* () {
      const { exit, writes, lines } = yield* attemptAccountWrite(configuredKey, markOnboardedWith(accountWriteKey));

      expect({ succeeded: Exit.isSuccess(exit), writes, lines }).toStrictEqual({
        succeeded: true,
        writes: ["user-ada"],
        lines: [],
      });
    }),
  );

  it.effect("refuses a wrong key without writing, and logs the refusal without key material", () =>
    Effect.gen(function* () {
      const wrongKey = Redacted.make("0f9e8d7c6b5a49382716f5e4d3c2b1a0ffeeddccbbaa99887766554433221100");
      const { exit, writes, lines } = yield* attemptAccountWrite(configuredKey, markOnboardedWith(wrongKey));

      assert.instanceOf(exit.pipe(failureOf, Option.getOrUndefined), AccountWriteRefused);
      expect({ writes, lines }).toStrictEqual({
        writes: [],
        lines: ['level=WARN message="Account write refused" operation=MarkOnboarded reason=mismatch'],
      });
      expect(Array.join(lines, "\n")).not.toContain(Redacted.value(wrongKey));
      expect(Array.join(lines, "\n")).not.toContain(Redacted.value(accountWriteKey));
    }),
  );

  it.effect("refuses every write when the auth Worker has no key of its own", () =>
    Effect.gen(function* () {
      const { exit, writes, lines } = yield* attemptAccountWrite(Option.none(), markOnboardedWith(accountWriteKey));

      assert.instanceOf(exit.pipe(failureOf, Option.getOrUndefined), AccountWriteRefused);
      expect({ writes, lines }).toStrictEqual({
        writes: [],
        lines: ['level=WARN message="Account write refused" operation=MarkOnboarded reason=unconfigured'],
      });
    }),
  );

  it.effect("gives the gateway's group only GetActor, and its binding cannot complete a keyless MarkOnboarded", () =>
    Effect.gen(function* () {
      const { exit, writes } = yield* attemptAccountWrite(configuredKey, (stub) =>
        Effect.flatMap(makeCloudflareNativeRpcClient(KeylessMarkOnboarded, stub), (client) =>
          client.MarkOnboarded({ userId: "user-ada" }),
        ),
      );

      expect({ gatewayRpcs: [...AuthRpcs.requests.keys()], succeeded: Exit.isSuccess(exit), writes }).toStrictEqual({
        gatewayRpcs: ["GetActor"],
        succeeded: false,
        writes: [],
      });
    }),
  );
});

const deleteAuthUserWith =
  (presentedKey: Redacted.Redacted): AccountWriteAttempt =>
  (stub) =>
    Effect.flatMap(makeCloudflareNativeRpcClient(AccountWriteRpcs, stub), (client) =>
      client.DeleteAuthUser({ userId: "user-ada", accountWriteKey: presentedKey }),
    );

const KeylessDeleteAuthUser = RpcGroup.make(
  Rpc.make("DeleteAuthUser", {
    payload: { userId: Schema.NonEmptyString },
    success: AccountDeleted,
    error: Schema.Union([AccountUpdateFailed, AccountWriteRefused, AccountNotDeletable]),
  }),
);

describe("DeleteAuthUser authorization", () => {
  it.effect("deletes when the caller presents the account write key", () =>
    Effect.gen(function* () {
      const { exit, writes } = yield* attemptAccountWrite(configuredKey, deleteAuthUserWith(accountWriteKey));

      expect({ deleted: exit.pipe(Exit.getSuccess, Option.getOrUndefined), writes }).toStrictEqual({
        deleted: AccountDeleted.make({}),
        writes: ["user-ada"],
      });
    }),
  );

  it.effect("refuses a wrong key without deleting, and logs the refusal without key material", () =>
    Effect.gen(function* () {
      const wrongKey = Redacted.make("0f9e8d7c6b5a49382716f5e4d3c2b1a0ffeeddccbbaa99887766554433221100");
      const { exit, writes, lines } = yield* attemptAccountWrite(configuredKey, deleteAuthUserWith(wrongKey));

      expect({ error: exit.pipe(failureOf, Option.getOrUndefined), writes, lines }).toStrictEqual({
        error: AccountWriteRefused.make({}),
        writes: [],
        lines: ['level=WARN message="Account write refused" operation=DeleteAuthUser reason=mismatch'],
      });
      expect(Array.join(lines, "\n")).not.toContain(Redacted.value(wrongKey));
    }),
  );

  it.effect("refuses every deletion when the auth Worker has no key of its own", () =>
    Effect.gen(function* () {
      const { exit, writes, lines } = yield* attemptAccountWrite(Option.none(), deleteAuthUserWith(accountWriteKey));

      expect({ error: exit.pipe(failureOf, Option.getOrUndefined), writes, lines }).toStrictEqual({
        error: AccountWriteRefused.make({}),
        writes: [],
        lines: ['level=WARN message="Account write refused" operation=DeleteAuthUser reason=unconfigured'],
      });
    }),
  );

  it.effect("cannot complete a keyless DeleteAuthUser", () =>
    Effect.gen(function* () {
      const { exit, writes } = yield* attemptAccountWrite(configuredKey, (stub) =>
        Effect.flatMap(makeCloudflareNativeRpcClient(KeylessDeleteAuthUser, stub), (client) =>
          client.DeleteAuthUser({ userId: "user-ada" }),
        ),
      );

      expect({ succeeded: Exit.isSuccess(exit), writes }).toStrictEqual({ succeeded: false, writes: [] });
    }),
  );
});

type AuthUserDeletionAdapter = {
  readonly findUserById: () => Promise<object | null>;
  readonly findMany?: () => Promise<ReadonlyArray<object>>;
  readonly deleteMany: () => Promise<number>;
};

const hostileClient = { id: hostileUserId, email: hostileEmail, role: "client" };

const failedAuthUserDeletion = Effect.fnUntraced(function* ({
  findUserById,
  findMany = () => Promise.resolve([]),
  deleteMany,
}: AuthUserDeletionAdapter) {
  const { result: error, lines } = yield* withLogLines(
    Effect.gen(function* () {
      const serverCall = yield* serveAuthRpcs(
        {
          api: { getSession: () => Effect.die("DeleteAuthUser never reads a session") },
          auth: Effect.succeed({
            $context: Promise.resolve({
              adapter: {
                update: () => Promise.reject(new Error("DeleteAuthUser never updates")),
                findMany,
                deleteMany,
              },
              internalAdapter: {
                findUserById,
                findUserByEmail: () => Promise.reject(new Error("DeleteAuthUser never reads by email")),
              },
            }),
          }),
        },
        configuredKey,
      );

      const context = yield* Effect.context();
      const client = yield* makeCloudflareNativeRpcClient(AccountWriteRpcs, cloudflareRpcStub(serverCall, context));

      return yield* Effect.flip(client.DeleteAuthUser({ userId: hostileUserId, accountWriteKey }));
    }),
  );

  const output = Array.join(lines, "\n");

  expect(output).not.toContain(hostileEmail);
  expect(output).not.toContain(hostileToken);
  expect(output).not.toContain(hostileUserId);

  return { error, lines };
});

const deletionFailedAt = (stage: string) => ({
  error: AccountUpdateFailed.make({}),
  lines: [
    `level=ERROR message="Account deletion failed" message=<redacted> operation=DeleteAuthUser stage=${stage} error=Error`,
  ],
});

describe("DeleteAuthUser failure diagnostics", () => {
  it.effect("classifies a rejected read of the user, with its cause redacted", () =>
    Effect.gen(function* () {
      const failure = yield* failedAuthUserDeletion({
        findUserById: () => Promise.reject(hostileError()),
        deleteMany: () => Promise.reject(new Error("a failed read deletes nothing")),
      });

      expect(failure).toStrictEqual(deletionFailedAt("read"));
    }),
  );

  it.effect("classifies a stored user without an address as a failed result, deleting nothing", () =>
    Effect.gen(function* () {
      const failure = yield* failedAuthUserDeletion({
        findUserById: () => Promise.resolve({ id: hostileUserId, role: "client" }),
        deleteMany: () => Promise.reject(new Error("an unreadable user deletes nothing")),
      });

      expect(failure.lines).toStrictEqual([
        'level=ERROR message="Account deletion failed" message=<redacted> operation=DeleteAuthUser stage=result error=SchemaError',
      ]);
    }),
  );

  it.effect("classifies a rejected magic-link search, and keeps the user so a retry can find its address", () =>
    Effect.gen(function* () {
      const failure = yield* failedAuthUserDeletion({
        findUserById: () => Promise.resolve(hostileClient),
        findMany: () => Promise.reject(hostileError()),
        deleteMany: () => Promise.reject(new Error("a failed link search deletes no user")),
      });

      expect(failure).toStrictEqual(deletionFailedAt("links"));
    }),
  );

  it.effect("classifies a rejected magic-link delete, and keeps the user", () =>
    Effect.gen(function* () {
      const value = yield* encodeJson({ type: "magic-link", email: hostileEmail }).pipe(Effect.orDie);

      const failure = yield* failedAuthUserDeletion({
        findUserById: () => Promise.resolve(hostileClient),
        findMany: () => Promise.resolve([{ identifier: "magic-link:t0k3n", value }]),
        deleteMany: () => Promise.reject(hostileError()),
      });

      expect(failure).toStrictEqual(deletionFailedAt("links"));
    }),
  );

  it.effect("classifies a rejected delete as a failed update, with its cause redacted", () =>
    Effect.gen(function* () {
      const failure = yield* failedAuthUserDeletion({
        findUserById: () => Promise.resolve(hostileClient),
        deleteMany: () => Promise.reject(hostileError()),
      });

      expect(failure).toStrictEqual(deletionFailedAt("delete"));
    }),
  );

  it.effect("classifies a rejected read after a delete that matched no client, with its cause redacted", () =>
    Effect.gen(function* () {
      const reads = [() => Promise.resolve(hostileClient), () => Promise.reject(hostileError())];

      const failure = yield* failedAuthUserDeletion({
        findUserById: () => (reads.shift() ?? (() => Promise.reject(new Error("read twice at most"))))(),
        deleteMany: () => Promise.resolve(0),
      });

      expect(failure).toStrictEqual(deletionFailedAt("read"));
    }),
  );
});

type StoredLink = { readonly identifier: string; readonly value: string };

const linkFor = Effect.fnUntraced(function* (identifier: string, email: string, name = "") {
  const value = yield* encodeJson({ email, name, attempt: 0 }).pipe(Effect.orDie);

  return { identifier: `magic-link:${identifier}`, value };
});

const deleteWithStoredLinks = Effect.fnUntraced(function* (stored: ReadonlyArray<StoredLink>) {
  let table = Array.sort(
    stored,
    Order.mapInput(Order.String, ({ identifier }: StoredLink) => identifier),
  );

  const serverCall = yield* serveAuthRpcs(
    {
      api: { getSession: () => Effect.die("DeleteAuthUser never reads a session") },
      auth: Effect.succeed({
        $context: Promise.resolve({
          adapter: {
            update: () => Promise.reject(new Error("DeleteAuthUser never updates")),
            findMany: async ({ limit, offset = 0 }: { readonly limit: number; readonly offset?: number }) =>
              table.slice(offset, offset + limit),
            deleteMany: async (query: AuthUserDeletion | MagicLinkDeletion) => {
              if (query.model === "user") {
                return 1;
              }

              const deleted = query.where[0].value;
              const before = table.length;

              table = Array.filter(table, ({ identifier }) => !deleted.includes(identifier));

              return before - table.length;
            },
          },
          internalAdapter: {
            findUserById: async (userId: string) => ({ id: userId, email: hostileEmail, role: "client" }),
            findUserByEmail: () => Promise.reject(new Error("DeleteAuthUser never reads by email")),
          },
        }),
      }),
    },
    configuredKey,
  );

  const context = yield* Effect.context();
  const client = yield* makeCloudflareNativeRpcClient(AccountWriteRpcs, cloudflareRpcStub(serverCall, context));
  const result = yield* client.DeleteAuthUser({ userId: hostileUserId, accountWriteKey });

  return { result, kept: Array.map(table, ({ identifier }) => identifier) };
});

describe("DeleteAuthUser magic-link search", () => {
  it.effect("deletes the address's link behind a full first page of other addresses' links that name it", () =>
    Effect.gen(function* () {
      const flood = yield* Effect.forEach(
        Array.range(0, 999),
        (index) =>
          linkFor(`a${String.padStart(4, "0")(globalThis.String(index))}`, `mallory${index}@example.com`, hostileEmail),
        { concurrency: 1 },
      );

      const ownLink = yield* linkFor("b-own", "Ada@Example.com");

      const { result, kept } = yield* deleteWithStoredLinks([...flood, ownLink]);

      expect({
        result,
        kept: kept.length,
        own: Array.filter(kept, (identifier) => String.endsWith("b-own")(identifier)),
      }).toStrictEqual({ result: AccountDeleted.make({}), kept: 1000, own: [] });
    }),
  );

  it.effect("deletes every one of the address's links when they fill more than one page", () =>
    Effect.gen(function* () {
      const own = yield* Effect.forEach(
        Array.range(0, 1499),
        (index) => linkFor(`own${String.padStart(4, "0")(globalThis.String(index))}`, hostileEmail),
        { concurrency: 1 },
      );

      const otherLink = yield* linkFor("z-other", "grace@example.com");

      const { result, kept } = yield* deleteWithStoredLinks([...own, otherLink]);

      expect({ result, kept }).toStrictEqual({ result: AccountDeleted.make({}), kept: ["magic-link:z-other"] });
    }),
  );
});

const origin = "http://localhost:3000";

const betterAuth = BetterAuth({
  ...makeAuthOptions({
    mail: { sendMagicLink: async () => {}, sendVerificationEmail: async () => {}, sendPasswordReset: async () => {} },
    logger: { disabled: true },
  }),
  baseURL: origin,
  secret: "test-secret-test-secret-test-secret",
  migrate: false,
});

type Auth = Effect.Success<typeof betterAuth>;

const AuthResponseBody = Schema.Struct({
  code: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  user: Schema.optional(Schema.Struct({ id: Schema.String })),
});

const decodeAuthResponseBody = Schema.decodeUnknownEffect(Schema.fromJsonString(AuthResponseBody));

type AuthRequestBody = Record.ReadonlyRecord<string, string | Record.ReadonlyRecord<string, string>>;

const post = Effect.fnUntraced(function* (auth: Auth, path: string, body: AuthRequestBody, sessionCookie = "") {
  const encodedBody = yield* encodeJson(body).pipe(Effect.orDie);

  const request = new Request(`${origin}/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "192.0.2.1", cookie: sessionCookie },
    body: encodedBody,
  });

  const response = yield* auth.fetch.pipe(
    Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(request)),
    Effect.map(HttpServerResponse.toWeb),
  );

  const text = yield* Effect.promise(() => response.text());
  const responseBody = yield* decodeAuthResponseBody(text);

  const issuedCookie = Function.pipe(
    response.headers.getSetCookie(),
    Array.map((setCookie) => String.split(setCookie, ";")[0]),
    Array.join("; "),
  );

  return { status: response.status, body: responseBody, cookie: issuedCookie };
});

type DirectUserUpdate = { emailVerified: true; role?: "superadmin" } | { status: string };

const updateUserDirectly = Effect.fnUntraced(function* (auth: Auth, userId: string, data: DirectUserUpdate) {
  const instance = yield* auth.auth;

  const context = yield* Effect.promise(() => instance.$context);

  yield* Effect.promise(() => context.internalAdapter.updateUser(userId, data));
});

const StoredUser = Schema.Struct({ status: Schema.String });

const storedStatus = Effect.fnUntraced(function* (auth: Auth, userId: string) {
  const instance = yield* auth.auth;

  const context = yield* Effect.promise(() => instance.$context);
  const found = yield* Effect.promise(() => context.internalAdapter.findUserById(userId));

  const user = yield* Schema.decodeUnknownEffect(StoredUser)(found);

  return user.status;
});

const signedInUser = Effect.fnUntraced(function* (
  auth: Auth,
  email: string,
  { signUpFields = {}, role }: { signUpFields?: { status?: "onboarded" }; role?: "superadmin" } = {},
) {
  const signUp = yield* post(auth, "/sign-up/email", {
    email,
    password: "password1234",
    name: "Ada",
    ...signUpFields,
  });

  const userId = signUp.body.user?.id ?? "";

  yield* updateUserDirectly(auth, userId, role === undefined ? { emailVerified: true } : { emailVerified: true, role });

  const signIn = yield* post(auth, "/sign-in/email", { email, password: "password1234" });

  return { userId, cookie: signIn.cookie };
});

const authRpcClients = Effect.fnUntraced(function* (auth: Auth) {
  const serverCall = yield* serveAuthRpcs(auth, configuredKey);
  const context = yield* Effect.context();
  const gateway = yield* makeCloudflareNativeRpcClient(AuthRpcs, cloudflareRpcStub(serverCall, context));
  const onboarding = yield* makeCloudflareNativeRpcClient(AccountWriteRpcs, cloudflareRpcStub(serverCall, context));

  return { gateway, onboarding };
});

const withBetterAuth = <A, E, R>(test: (auth: Auth) => Effect.Effect<A, E, R>) =>
  Effect.flatMap(betterAuth, test).pipe(Effect.provide([Memory(), Alchemy.RuntimeContext.phantom]));

const identityOf = (actor: Actor | null) => {
  if (actor === null) {
    return null;
  }

  const { sessionStartedAt: _startedAt, ...identity } = actor;

  return identity;
};

describe("account status", () => {
  it.effect("starts as created even when the client sends a status at sign-up", () =>
    withBetterAuth((auth) =>
      Effect.gen(function* () {
        const ada = yield* signedInUser(auth, "ada@example.com", { signUpFields: { status: "onboarded" } });
        const { gateway } = yield* authRpcClients(auth);

        const actor = yield* gateway.GetActor({ cookie: ada.cookie }).pipe(Effect.map(identityOf));

        expect(actor).toStrictEqual({ userId: ada.userId, role: "client", status: "created" });
      }),
    ),
  );

  it.effect("refuses a client update that sets the status", () =>
    withBetterAuth((auth) =>
      Effect.gen(function* () {
        const ada = yield* signedInUser(auth, "ada@example.com");
        const { gateway } = yield* authRpcClients(auth);

        const update = yield* post(auth, "/update-user", { status: "onboarded" }, ada.cookie);
        const actor = yield* gateway.GetActor({ cookie: ada.cookie }).pipe(Effect.map(identityOf));

        expect({ status: update.status, code: update.body.code, actor }).toStrictEqual({
          status: 400,
          code: "FIELD_NOT_ALLOWED",
          actor: { userId: ada.userId, role: "client", status: "created" },
        });
      }),
    ),
  );

  it.effect("MarkOnboarded sets the status, and a second call succeeds and keeps it", () =>
    withBetterAuth((auth) =>
      Effect.gen(function* () {
        const ada = yield* signedInUser(auth, "ada@example.com");
        const { gateway, onboarding } = yield* authRpcClients(auth);

        yield* onboarding.MarkOnboarded({ userId: ada.userId, accountWriteKey });
        const afterFirst = yield* gateway.GetActor({ cookie: ada.cookie }).pipe(Effect.map(identityOf));
        yield* onboarding.MarkOnboarded({ userId: ada.userId, accountWriteKey });
        const afterSecond = yield* gateway.GetActor({ cookie: ada.cookie }).pipe(Effect.map(identityOf));

        expect([afterFirst, afterSecond]).toStrictEqual([
          { userId: ada.userId, role: "client", status: "onboarded" },
          { userId: ada.userId, role: "client", status: "onboarded" },
        ]);
      }),
    ),
  );

  it.effect("MarkOnboarded refuses an unknown user as not onboardable, logging the reason", () =>
    withBetterAuth((auth) =>
      Effect.gen(function* () {
        const { result: error, lines } = yield* withLogLines(
          Effect.gen(function* () {
            const { onboarding } = yield* authRpcClients(auth);

            return yield* Effect.flip(onboarding.MarkOnboarded({ userId: "user_unknown", accountWriteKey }));
          }),
        );

        expect({ error, lines }).toStrictEqual({
          error: AccountNotOnboardable.make({ reason: "missing-user" }),
          lines: ['level=WARN message="Account not onboardable" operation=MarkOnboarded reason=missing-user'],
        });
      }),
    ),
  );

  it.effect("MarkOnboarded refuses a status it may not move to onboarded, and leaves that status in place", () =>
    withBetterAuth((auth) =>
      Effect.gen(function* () {
        const ada = yield* signedInUser(auth, "ada@example.com");
        const { onboarding } = yield* authRpcClients(auth);

        yield* updateUserDirectly(auth, ada.userId, { status: "suspended" });
        const error = yield* Effect.flip(onboarding.MarkOnboarded({ userId: ada.userId, accountWriteKey }));
        const stored = yield* storedStatus(auth, ada.userId);

        expect({ error, stored }).toStrictEqual({
          error: AccountNotOnboardable.make({ reason: "disallowed-status" }),
          stored: "suspended",
        });
      }),
    ),
  );

  it.effect("refuses a superadmin update that sets the status and accepts one that sets the name", () =>
    withBetterAuth((auth) =>
      Effect.gen(function* () {
        const ada = yield* signedInUser(auth, "ada@example.com");
        const owner = yield* signedInUser(auth, "owner@example.com", { role: "superadmin" });
        const { gateway } = yield* authRpcClients(auth);

        const statusUpdate = yield* post(
          auth,
          "/admin/update-user",
          { userId: ada.userId, data: { status: "onboarded" } },
          owner.cookie,
        );

        const nameUpdate = yield* post(
          auth,
          "/admin/update-user",
          { userId: ada.userId, data: { name: "Ada Lovelace" } },
          owner.cookie,
        );

        const actor = yield* gateway.GetActor({ cookie: ada.cookie }).pipe(Effect.map(identityOf));

        expect({
          statusUpdate: { status: statusUpdate.status, code: statusUpdate.body.code },
          nameUpdate: { status: nameUpdate.status, name: nameUpdate.body.name },
          actor,
        }).toStrictEqual({
          statusUpdate: { status: 400, code: "FIELD_NOT_ALLOWED" },
          nameUpdate: { status: 200, name: "Ada Lovelace" },
          actor: { userId: ada.userId, role: "client", status: "created" },
        });
      }),
    ),
  );

  it.effect("refuses a superadmin that creates a user with a status", () =>
    withBetterAuth((auth) =>
      Effect.gen(function* () {
        const owner = yield* signedInUser(auth, "owner@example.com", { role: "superadmin" });

        const created = yield* post(
          auth,
          "/admin/create-user",
          { email: "grace@example.com", password: "password1234", name: "Grace", data: { status: "onboarded" } },
          owner.cookie,
        );

        expect({ status: created.status, code: created.body.code }).toStrictEqual({
          status: 400,
          code: "FIELD_NOT_ALLOWED",
        });
      }),
    ),
  );
});

describe("GetContact", () => {
  it.effect("returns the user's email, redacted, to a caller with the account write key", () =>
    withBetterAuth((auth) =>
      Effect.gen(function* () {
        const ada = yield* signedInUser(auth, "ada@example.com");
        const { onboarding } = yield* authRpcClients(auth);

        const { email } = yield* onboarding.GetContact({ userId: ada.userId, accountWriteKey });

        const shown = yield* encodeJson({ email }).pipe(Effect.orDie);

        expect({ shown, email: Redacted.value(email) }).toStrictEqual({
          shown: '{"email":"<redacted>"}',
          email: "ada@example.com",
        });
      }),
    ),
  );

  it.effect("refuses a wrong key, and logs the refusal without key material", () =>
    withBetterAuth((auth) =>
      Effect.gen(function* () {
        const ada = yield* signedInUser(auth, "ada@example.com");
        const wrongKey = Redacted.make("0f9e8d7c6b5a49382716f5e4d3c2b1a0ffeeddccbbaa99887766554433221100");

        const { result: error, lines } = yield* withLogLines(
          Effect.gen(function* () {
            const { onboarding } = yield* authRpcClients(auth);

            return yield* Effect.flip(onboarding.GetContact({ userId: ada.userId, accountWriteKey: wrongKey }));
          }),
        );

        expect({ error, lines }).toStrictEqual({
          error: AccountWriteRefused.make({}),
          lines: ['level=WARN message="Account write refused" operation=GetContact reason=mismatch'],
        });
        expect(Array.join(lines, "\n")).not.toContain(Redacted.value(wrongKey));
        expect(Array.join(lines, "\n")).not.toContain("ada@example.com");
      }),
    ),
  );

  it.effect("refuses every caller when the auth Worker has no key of its own", () =>
    withBetterAuth((auth) =>
      Effect.gen(function* () {
        const ada = yield* signedInUser(auth, "ada@example.com");

        const serverCall = yield* serveAuthRpcs(auth, Option.none());
        const context = yield* Effect.context();

        const onboarding = yield* makeCloudflareNativeRpcClient(
          AccountWriteRpcs,
          cloudflareRpcStub(serverCall, context),
        );

        const error = yield* Effect.flip(onboarding.GetContact({ userId: ada.userId, accountWriteKey }));

        expect(error).toStrictEqual(AccountWriteRefused.make({}));
      }),
    ),
  );

  it.effect("answers ContactNotFound for an unknown user, logging it without the id", () =>
    withBetterAuth((auth) =>
      Effect.gen(function* () {
        const { result: error, lines } = yield* withLogLines(
          Effect.gen(function* () {
            const { onboarding } = yield* authRpcClients(auth);

            return yield* Effect.flip(onboarding.GetContact({ userId: "user_unknown", accountWriteKey }));
          }),
        );

        expect({ error, lines }).toStrictEqual({
          error: ContactNotFound.make({}),
          lines: ['level=WARN message="Contact not found" operation=GetContact'],
        });
      }),
    ),
  );

  it.effect("classifies a stored address that is not one as a failed lookup, with the row redacted", () =>
    Effect.gen(function* () {
      const { result: error, lines } = yield* withLogLines(
        Effect.gen(function* () {
          const serverCall = yield* serveAuthRpcs(
            {
              api: { getSession: () => Effect.die("GetContact never reads a session") },
              auth: Effect.succeed({
                $context: Promise.resolve({
                  adapter: {
                    update: () => Promise.reject(new Error("GetContact never writes")),
                    findMany: () => Promise.reject(new Error("GetContact never searches")),
                    deleteMany: () => Promise.reject(new Error("GetContact never deletes")),
                  },
                  internalAdapter: {
                    findUserById: async () => ({ id: hostileUserId, email: `${hostileEmail} <${hostileToken}>` }),
                    findUserByEmail: () => Promise.reject(new Error("GetContact never reads by email")),
                  },
                }),
              }),
            },
            configuredKey,
          );

          const context = yield* Effect.context();
          const client = yield* makeCloudflareNativeRpcClient(AccountWriteRpcs, cloudflareRpcStub(serverCall, context));

          return yield* Effect.flip(client.GetContact({ userId: hostileUserId, accountWriteKey }));
        }),
      );

      assert.instanceOf(error, ContactLookupFailed);
      expect(lines).toStrictEqual([
        'level=ERROR message="Contact lookup failed" message=<redacted> operation=GetContact stage=result error=SchemaError',
      ]);
      expect(Array.join(lines, "\n")).not.toContain(hostileEmail);
      expect(Array.join(lines, "\n")).not.toContain(hostileToken);
    }),
  );
});

describe("DeleteAuthUser", () => {
  it.effect("deletes a client so its session no longer resolves, and answers a repeat as deleted", () =>
    withBetterAuth((auth) =>
      Effect.gen(function* () {
        const ada = yield* signedInUser(auth, "ada@example.com");
        const grace = yield* signedInUser(auth, "grace@example.com");

        const { result, lines } = yield* withLogLines(
          Effect.gen(function* () {
            const { onboarding } = yield* authRpcClients(auth);
            const first = yield* onboarding.DeleteAuthUser({ userId: ada.userId, accountWriteKey });
            const repeat = yield* onboarding.DeleteAuthUser({ userId: ada.userId, accountWriteKey });

            return { first, repeat };
          }),
        );

        const { gateway } = yield* authRpcClients(auth);
        const adaActor = yield* gateway.GetActor({ cookie: ada.cookie }).pipe(Effect.map(identityOf));
        const graceActor = yield* gateway.GetActor({ cookie: grace.cookie }).pipe(Effect.map(identityOf));

        expect({ ...result, lines, adaActor, graceActor }).toStrictEqual({
          first: AccountDeleted.make({}),
          repeat: AccountDeleted.make({}),
          lines: ['level=INFO message="Account deleted" operation=DeleteAuthUser'],
          adaActor: null,
          graceActor: { userId: grace.userId, role: "client", status: "created" },
        });
      }),
    ),
  );

  it.effect("answers an unknown user as deleted, without a log line", () =>
    withBetterAuth((auth) =>
      Effect.gen(function* () {
        const { result, lines } = yield* withLogLines(
          Effect.flatMap(authRpcClients(auth), ({ onboarding }) =>
            onboarding.DeleteAuthUser({ userId: "user_unknown", accountWriteKey }),
          ),
        );

        expect({ result, lines }).toStrictEqual({ result: AccountDeleted.make({}), lines: [] });
      }),
    ),
  );

  it.effect("refuses a superadmin as not deletable and keeps it signed in", () =>
    withBetterAuth((auth) =>
      Effect.gen(function* () {
        const owner = yield* signedInUser(auth, "owner@example.com", { role: "superadmin" });

        const { result: error, lines } = yield* withLogLines(
          Effect.flatMap(authRpcClients(auth), ({ onboarding }) =>
            Effect.flip(onboarding.DeleteAuthUser({ userId: owner.userId, accountWriteKey })),
          ),
        );

        const { gateway } = yield* authRpcClients(auth);
        const actor = yield* gateway.GetActor({ cookie: owner.cookie }).pipe(Effect.map(identityOf));

        expect({ error, lines, actor }).toStrictEqual({
          error: AccountNotDeletable.make({}),
          lines: ['level=WARN message="Account not deletable" operation=DeleteAuthUser'],
          actor: { userId: owner.userId, role: "superadmin", status: "created" },
        });
      }),
    ),
  );
});

const byId = (userId: string) => AuthUserTarget.cases.UserId.make({ userId });

const byEmail = (email: string) => AuthUserTarget.cases.Email.make({ email: Redacted.make(EmailAddress.make(email)) });

describe("DescribeAuthUser", () => {
  it.effect(
    "names a client by its id or its address in any case, and anyone else as not a client, without a log line",
    () =>
      withBetterAuth((auth) =>
        Effect.gen(function* () {
          const ada = yield* signedInUser(auth, "ada@example.com");
          const owner = yield* signedInUser(auth, "owner@example.com", { role: "superadmin" });

          const { result, lines } = yield* withLogLines(
            Effect.gen(function* () {
              const { onboarding } = yield* authRpcClients(auth);

              return yield* Effect.all(
                {
                  clientById: onboarding.DescribeAuthUser({ target: byId(ada.userId), accountWriteKey }),
                  clientByEmail: onboarding.DescribeAuthUser({ target: byEmail("Ada@Example.com"), accountWriteKey }),
                  ownerById: onboarding.DescribeAuthUser({ target: byId(owner.userId), accountWriteKey }),
                  ownerByEmail: onboarding.DescribeAuthUser({ target: byEmail("owner@example.com"), accountWriteKey }),
                  unknownId: Effect.flip(
                    onboarding.DescribeAuthUser({ target: byId("user_unknown"), accountWriteKey }),
                  ),
                  unknownEmail: Effect.flip(
                    onboarding.DescribeAuthUser({ target: byEmail("nobody@example.com"), accountWriteKey }),
                  ),
                },
                { concurrency: 1 },
              );
            }),
          );

          expect({ result, lines }).toStrictEqual({
            result: {
              clientById: { userId: ada.userId, kind: "client" },
              clientByEmail: { userId: ada.userId, kind: "client" },
              ownerById: { userId: owner.userId, kind: "not-client" },
              ownerByEmail: { userId: owner.userId, kind: "not-client" },
              unknownId: AuthUserMissing.make({}),
              unknownEmail: AuthUserMissing.make({}),
            },
            lines: [],
          });
        }),
      ),
  );

  it.effect(
    "refuses a wrong key or an auth Worker without one before it reads, and logs neither the id nor the address",
    () =>
      Effect.gen(function* () {
        const reads: globalThis.Array<string> = [];
        const wrongKey = Redacted.make("0f9e8d7c6b5a49382716f5e4d3c2b1a0ffeeddccbbaa99887766554433221100");

        const opened = Effect.fnUntraced(function* (expectedKey: Option.Option<Redacted.Redacted>) {
          const serverCall = yield* serveAuthRpcs(
            {
              api: { getSession: () => Effect.die("DescribeAuthUser never reads a session") },
              auth: Effect.succeed({
                $context: Promise.resolve({
                  adapter: {
                    update: () => Promise.reject(new Error("DescribeAuthUser never writes")),
                    findMany: () => Promise.reject(new Error("DescribeAuthUser never searches")),
                    deleteMany: () => Promise.reject(new Error("DescribeAuthUser never deletes")),
                  },
                  internalAdapter: {
                    findUserById: async (userId: string) => {
                      reads.push(userId);

                      return { id: userId, role: "client" };
                    },
                    findUserByEmail: async (email: string) => {
                      reads.push(email);

                      return { user: { id: hostileUserId, role: "client" } };
                    },
                  },
                }),
              }),
            },
            expectedKey,
          );

          const context = yield* Effect.context();

          return yield* makeCloudflareNativeRpcClient(AccountWriteRpcs, cloudflareRpcStub(serverCall, context));
        });

        const { result, lines } = yield* withLogLines(
          Effect.gen(function* () {
            const configured = yield* opened(configuredKey);
            const unconfigured = yield* opened(Option.none());

            return yield* Effect.all(
              {
                wrongKeyById: Effect.flip(
                  configured.DescribeAuthUser({ target: byId(hostileUserId), accountWriteKey: wrongKey }),
                ),
                wrongKeyByEmail: Effect.flip(
                  configured.DescribeAuthUser({ target: byEmail(hostileEmail), accountWriteKey: wrongKey }),
                ),
                unconfigured: Effect.flip(
                  unconfigured.DescribeAuthUser({ target: byEmail(hostileEmail), accountWriteKey }),
                ),
              },
              { concurrency: 1 },
            );
          }),
        );

        expect({ result, reads, lines }).toStrictEqual({
          result: {
            wrongKeyById: AccountWriteRefused.make({}),
            wrongKeyByEmail: AccountWriteRefused.make({}),
            unconfigured: AccountWriteRefused.make({}),
          },
          reads: [],
          lines: [
            'level=WARN message="Account write refused" operation=DescribeAuthUser reason=mismatch',
            'level=WARN message="Account write refused" operation=DescribeAuthUser reason=mismatch',
            'level=WARN message="Account write refused" operation=DescribeAuthUser reason=unconfigured',
          ],
        });
      }),
  );

  it.effect("classifies a failed read as a failed lookup, with its cause redacted and no id or address logged", () =>
    Effect.gen(function* () {
      const { result: error, lines } = yield* withLogLines(
        Effect.gen(function* () {
          const serverCall = yield* serveAuthRpcs(
            {
              api: { getSession: () => Effect.die("DescribeAuthUser never reads a session") },
              auth: Effect.succeed({
                $context: Promise.resolve({
                  adapter: {
                    update: () => Promise.reject(new Error("DescribeAuthUser never writes")),
                    findMany: () => Promise.reject(new Error("DescribeAuthUser never searches")),
                    deleteMany: () => Promise.reject(new Error("DescribeAuthUser never deletes")),
                  },
                  internalAdapter: {
                    findUserById: () => Promise.reject(new Error("DescribeAuthUser reads this target by email")),
                    findUserByEmail: () => Promise.reject(hostileError()),
                  },
                }),
              }),
            },
            configuredKey,
          );

          const context = yield* Effect.context();
          const client = yield* makeCloudflareNativeRpcClient(AccountWriteRpcs, cloudflareRpcStub(serverCall, context));

          return yield* Effect.flip(client.DescribeAuthUser({ target: byEmail(hostileEmail), accountWriteKey }));
        }),
      );

      expect({ error, lines }).toStrictEqual({
        error: AuthUserLookupFailed.make({}),
        lines: [
          'level=ERROR message="Auth user lookup failed" message=<redacted> operation=DescribeAuthUser stage=read error=Error',
        ],
      });
      expect(Array.join(lines, "\n")).not.toContain(hostileEmail);
      expect(Array.join(lines, "\n")).not.toContain(hostileToken);
    }),
  );
});
