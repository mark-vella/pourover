import * as Alchemy from "alchemy";
import { betterAuth } from "better-auth";
import { eq, inArray, like, sql } from "drizzle-orm";
import * as DrizzlePg from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import * as Array from "effect/Array";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { Pool } from "pg";

import { Database } from "@alchemy.run/better-auth";
import { makeApiProxy } from "@alchemy.run/better-auth/ApiProxy";
import { assert, describe, it } from "@effect/vitest";

import { makeRedactingAuthLogger } from "@pourover/auth/AuthLogger";
import { makeAuthOptions } from "@pourover/auth/AuthOptions";
import {
  AccountDeleted,
  AccountNotDeletable,
  AccountUpdateFailed,
  AccountWriteRpcs,
  AuthRpcs,
  AuthUserMissing,
  AuthUserTarget,
} from "@pourover/auth/AuthRpcs";
import { account, relations, session, user, verification } from "@pourover/db/schema";
import { EmailAddress } from "@pourover/mail";

import { authDatabase } from "../../src/auth/authDatabase.ts";
import { serveAuthRpcs } from "../../src/auth/Session.ts";
import {
  type CloudflareNativeRpcStubCall,
  makeCloudflareNativeRpcClient,
} from "../../src/rpc/CloudflareNativeRpcClient.ts";
import type { CloudflareNativeRpcHandler } from "../../src/rpc/CloudflareNativeRpcHandler.ts";
import { withLogLines } from "../support/withLogLines.ts";

const accountWriteKey = Redacted.make("5d0c9e1f7a3b48e2b6c1d9f04a7e3b2c8f6d1a0e9b4c7f2a5e8d3b6c9f0a1e4d");

const nativeStub =
  (serverCall: CloudflareNativeRpcHandler, calleeContext: Context.Context<never>): CloudflareNativeRpcStubCall =>
  (request) =>
    serverCall(structuredClone(request)).pipe(
      Effect.updateContext((_callerContext: Context.Context<never>) => calleeContext),
      Effect.map((batch) => structuredClone(batch)),
    );

const decodeMagicLinkValue = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ email: Schema.String })));

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const harness = Effect.gen(function* () {
  const url = yield* Config.Redacted("POUROVER_TEST_POSTGRES_URL");
  const path = yield* Path.Path;
  const migrations = yield* path.fromFileUrl(new URL("../../../../packages/db/migrations", import.meta.url));

  const pool = yield* Effect.acquireRelease(
    Effect.sync(() => new Pool({ connectionString: Redacted.value(url), max: 1, connectionTimeoutMillis: 2_000 })),
    (opened) => Effect.promise(() => opened.end()),
  );

  const db = DrizzlePg.drizzle({ client: pool, relations });
  const built = yield* Effect.succeed(db).pipe(authDatabase, Layer.build);
  const adapter = yield* Context.get(built, Database).runtime;
  const logger = yield* makeRedactingAuthLogger;

  const instance = betterAuth({
    ...makeAuthOptions({
      mail: {
        sendMagicLink: () => Promise.resolve(),
        sendVerificationEmail: () => Promise.resolve(),
        sendPasswordReset: () => Promise.resolve(),
      },
      logger,
    }),
    database: adapter,
    secret: "synthetic-secret-for-a-local-test-database",
    baseURL: "http://localhost:8787",
  });

  yield* Effect.promise(() => migrate(db, { migrationsFolder: migrations }));
  yield* Effect.promise(() => db.execute(sql`TRUNCATE "user", "verification" CASCADE`));

  const context = yield* Effect.promise(() => instance.$context);

  const signUp = Effect.fnUntraced(function* (email: string, role: "client" | "superadmin") {
    const { user: created } = yield* Effect.promise(() =>
      instance.api.signUpEmail({ body: { name: "Ada", email, password: "correct horse battery staple" } }),
    );

    yield* Effect.promise(() => db.update(user).set({ role }).where(eq(user.id, created.id)));
    yield* Effect.promise(() => context.internalAdapter.createSession(created.id, false));
    yield* Effect.promise(() => context.internalAdapter.createSession(created.id, false));

    return created.id;
  });

  const rowsOf = Effect.fnUntraced(function* (userIds: ReadonlyArray<string>) {
    const users = yield* Effect.promise(() =>
      db
        .select({ id: user.id })
        .from(user)
        .where(inArray(user.id, [...userIds])),
    );

    const sessions = yield* Effect.promise(() =>
      db
        .select({ id: session.id })
        .from(session)
        .where(inArray(session.userId, [...userIds])),
    );

    const accounts = yield* Effect.promise(() =>
      db
        .select({ id: account.id })
        .from(account)
        .where(inArray(account.userId, [...userIds])),
    );

    return { users: users.length, sessions: sessions.length, accounts: accounts.length };
  });

  const serve = Effect.fnUntraced(function* (expectedKey: Option.Option<Redacted.Redacted>) {
    const serverCall = yield* serveAuthRpcs(
      { api: makeApiProxy(Effect.succeed(instance)), auth: Effect.succeed(instance) },
      expectedKey,
    );

    const callerContext = yield* Effect.context();

    return yield* makeCloudflareNativeRpcClient(AccountWriteRpcs, nativeStub(serverCall, callerContext));
  });

  const gateway = Effect.gen(function* () {
    const serverCall = yield* serveAuthRpcs(
      { api: makeApiProxy(Effect.succeed(instance)), auth: Effect.succeed(instance) },
      Option.none(),
    );

    const callerContext = yield* Effect.context();

    return yield* makeCloudflareNativeRpcClient(AuthRpcs, nativeStub(serverCall, callerContext));
  });

  const signIn = Effect.fnUntraced(function* (email: string) {
    const { headers } = yield* Effect.promise(() =>
      instance.api.signInEmail({ body: { email, password: "correct horse battery staple" }, returnHeaders: true }),
    );

    return String.split(headers.get("set-cookie") ?? "", ";")[0] ?? "";
  });

  const refresh = (cookie: string) =>
    Effect.promise(() => instance.api.getSession({ headers: new Headers({ cookie }) }));

  const verifyEmail = (userId: string) =>
    Effect.promise(() => db.update(user).set({ emailVerified: true }).where(eq(user.id, userId)));

  const sessionsOf = (userId: string) =>
    Effect.promise(() =>
      db
        .select({ createdAt: session.createdAt, expiresAt: session.expiresAt })
        .from(session)
        .where(eq(session.userId, userId))
        .orderBy(session.createdAt),
    );

  const requestMagicLink = (email: string) =>
    Effect.promise(() =>
      instance.api.signInMagicLink({ body: { email }, headers: new Headers({ "x-forwarded-for": "192.0.2.1" }) }),
    );

  const pendingLinkEmails = Effect.gen(function* () {
    const rows = yield* Effect.promise(() =>
      db.select({ value: verification.value }).from(verification).where(like(verification.identifier, "magic-link:%")),
    );

    const links = yield* Effect.forEach(rows, ({ value }) => decodeMagicLinkValue(value), { concurrency: 1 });

    return Array.sort(
      Array.map(links, ({ email }) => email),
      Order.String,
    );
  });

  return {
    db,
    signUp,
    rowsOf,
    serve,
    gateway,
    signIn,
    refresh,
    verifyEmail,
    sessionsOf,
    requestMagicLink,
    pendingLinkEmails,
  };
}).pipe(Effect.provide([Path.layer]));

const onPostgres = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide([Alchemy.RuntimeContext.phantom]));

describe("DeleteAuthUser on Postgres through Better Auth's Drizzle adapter", () => {
  it.effect(
    "deletes a client with its sessions and accounts, leaves another client whole, and answers a repeat as deleted",
    () =>
      onPostgres(
        Effect.gen(function* () {
          const { signUp, rowsOf, serve } = yield* harness;
          const ada = yield* signUp("ada@example.test", "client");
          const grace = yield* signUp("grace@example.test", "client");
          const before = yield* rowsOf([ada]);

          const { result, lines } = yield* withLogLines(
            Effect.gen(function* () {
              const onboarding = yield* serve(Option.some(accountWriteKey));
              const first = yield* onboarding.DeleteAuthUser({ userId: ada, accountWriteKey });
              const repeat = yield* onboarding.DeleteAuthUser({ userId: ada, accountWriteKey });

              return { first, repeat };
            }),
          );

          const deleted = yield* rowsOf([ada]);
          const other = yield* rowsOf([grace]);

          assert.deepStrictEqual(
            { before, ...result, lines, deleted, other },
            {
              before: { users: 1, sessions: 2, accounts: 1 },
              first: AccountDeleted.make({}),
              lines: ['level=INFO message="Account deleted" operation=DeleteAuthUser'],
              repeat: AccountDeleted.make({}),
              deleted: { users: 0, sessions: 0, accounts: 0 },
              other: { users: 1, sessions: 2, accounts: 1 },
            },
          );
        }),
      ),
    30_000,
  );

  it.effect("refuses a superadmin and keeps its user, sessions and accounts", () =>
    onPostgres(
      Effect.gen(function* () {
        const { signUp, rowsOf, serve } = yield* harness;
        const owner = yield* signUp("owner@example.test", "superadmin");
        const onboarding = yield* serve(Option.some(accountWriteKey));

        const error = yield* Effect.flip(onboarding.DeleteAuthUser({ userId: owner, accountWriteKey }));
        const kept = yield* rowsOf([owner]);

        assert.deepStrictEqual(
          { error, kept },
          { error: AccountNotDeletable.make({}), kept: { users: 1, sessions: 2, accounts: 1 } },
        );
      }),
    ),
  );

  it.effect(
    "deletes the address's pending magic links in any case, and keeps every other address's, wildcards and near names included",
    () =>
      onPostgres(
        Effect.gen(function* () {
          const { signUp, serve, requestMagicLink, pendingLinkEmails } = yield* harness;
          const ada = yield* signUp("a_da@example.test", "client");

          yield* Effect.forEach(
            [
              "a_da@example.test",
              "A_Da@Example.TEST",
              "abda@example.test",
              "xa_da@example.test",
              "a_da@example.test.uk",
              "grace@example.test",
            ],
            requestMagicLink,
            { concurrency: 1 },
          );

          const before = yield* pendingLinkEmails;

          const { result, lines } = yield* withLogLines(
            Effect.flatMap(serve(Option.some(accountWriteKey)), (onboarding) =>
              onboarding.DeleteAuthUser({ userId: ada, accountWriteKey }),
            ),
          );

          const after = yield* pendingLinkEmails;
          const onboarding = yield* serve(Option.some(accountWriteKey));
          const repeat = yield* onboarding.DeleteAuthUser({ userId: ada, accountWriteKey });

          assert.deepStrictEqual(
            { before, result, lines, after, repeat },
            {
              before: [
                "A_Da@Example.TEST",
                "a_da@example.test",
                "a_da@example.test.uk",
                "abda@example.test",
                "grace@example.test",
                "xa_da@example.test",
              ],
              result: AccountDeleted.make({}),
              lines: ['level=INFO message="Account deleted" operation=DeleteAuthUser'],
              after: ["a_da@example.test.uk", "abda@example.test", "grace@example.test", "xa_da@example.test"],
              repeat: AccountDeleted.make({}),
            },
          );
        }),
      ),
    30_000,
  );

  it.effect(
    "deletes the address's pending magic link behind more than a page of other addresses' links that name it",
    () =>
      onPostgres(
        Effect.gen(function* () {
          const { db, signUp, serve, pendingLinkEmails } = yield* harness;
          const ada = yield* signUp("ada@example.test", "client");
          const expiresAt = DateTime.toDate(DateTime.makeUnsafe("2099-01-01T00:00:00.000Z"));

          const floodValue = yield* encodeJson({
            email: "mallory@example.test",
            name: "ada@example.test",
            attempt: 0,
          }).pipe(Effect.orDie);

          const ownValue = yield* encodeJson({ email: "ada@example.test", name: "", attempt: 0 }).pipe(Effect.orDie);

          const flood = Array.makeBy(1200, (index) => ({
            id: `flood-${index}`,
            identifier: `magic-link:aa-flood-${String.padStart(4, "0")(globalThis.String(index))}`,
            value: floodValue,
            expiresAt,
          }));

          yield* Effect.promise(() =>
            db.insert(verification).values([
              ...flood,
              {
                id: "own",
                identifier: "magic-link:zz-own",
                value: ownValue,
                expiresAt,
              },
            ]),
          );

          const onboarding = yield* serve(Option.some(accountWriteKey));
          const result = yield* onboarding.DeleteAuthUser({ userId: ada, accountWriteKey });
          const after = yield* pendingLinkEmails;

          assert.deepStrictEqual(
            { result, kept: after.length, own: Array.filter(after, (email) => email === "ada@example.test") },
            { result: AccountDeleted.make({}), kept: 1200, own: [] },
          );
        }),
      ),
    30_000,
  );

  it.effect("keeps a superadmin's pending magic links when it refuses to delete the superadmin", () =>
    onPostgres(
      Effect.gen(function* () {
        const { signUp, serve, requestMagicLink, pendingLinkEmails } = yield* harness;
        const owner = yield* signUp("owner@example.test", "superadmin");
        const onboarding = yield* serve(Option.some(accountWriteKey));

        yield* requestMagicLink("owner@example.test");

        const error = yield* Effect.flip(onboarding.DeleteAuthUser({ userId: owner, accountWriteKey }));
        const kept = yield* pendingLinkEmails;

        assert.deepStrictEqual({ error, kept }, { error: AccountNotDeletable.make({}), kept: ["owner@example.test"] });
      }),
    ),
  );

  it.effect("leaves the user, its sessions and its accounts whole when the cascade fails", () =>
    onPostgres(
      Effect.gen(function* () {
        const { db, signUp, rowsOf, serve } = yield* harness;
        const ada = yield* signUp("ada@example.test", "client");
        const onboarding = yield* serve(Option.some(accountWriteKey));

        yield* Effect.acquireRelease(
          Effect.gen(function* () {
            yield* Effect.promise(() =>
              db.execute(
                sql`CREATE OR REPLACE FUNCTION delete_auth_user_test_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic cascade failure'; END $$`,
              ),
            );
            yield* Effect.promise(() =>
              db.execute(
                sql`CREATE TRIGGER delete_auth_user_test_refuse AFTER DELETE ON account FOR EACH ROW EXECUTE FUNCTION delete_auth_user_test_refuse()`,
              ),
            );
          }),
          () =>
            Effect.gen(function* () {
              yield* Effect.promise(() =>
                db.execute(sql`DROP TRIGGER IF EXISTS delete_auth_user_test_refuse ON account`),
              );
              yield* Effect.promise(() => db.execute(sql`DROP FUNCTION IF EXISTS delete_auth_user_test_refuse()`));
            }),
        );

        const error = yield* Effect.flip(onboarding.DeleteAuthUser({ userId: ada, accountWriteKey }));
        const kept = yield* rowsOf([ada]);

        assert.deepStrictEqual(
          { error, kept },
          { error: AccountUpdateFailed.make({}), kept: { users: 1, sessions: 2, accounts: 1 } },
        );
      }),
    ),
  );
});

describe("GetActor on Postgres through Better Auth's Drizzle adapter", () => {
  it.effect(
    "carries when the session was signed in, keeps it across a refresh, starts later on a new sign-in, and drops it when impersonated",
    () =>
      onPostgres(
        Effect.gen(function* () {
          const { db, signUp, verifyEmail, signIn, refresh, sessionsOf, gateway } = yield* harness;
          const ada = yield* signUp("ada@example.test", "client");
          yield* Effect.promise(() => db.delete(session).where(eq(session.userId, ada)));
          yield* verifyEmail(ada);
          const lookup = yield* gateway;

          const firstCookie = yield* signIn("ada@example.test");
          const signedIn = yield* lookup.GetActor({ cookie: firstCookie });
          const [stored] = yield* sessionsOf(ada);

          // Better Auth refreshes against the wall clock, while it.effect's TestClock starts at the epoch.
          const wallNow = yield* TestClock.withLive(DateTime.now);
          const dueForRefresh = DateTime.toDate(DateTime.add(wallNow, { hours: 1 }));
          yield* Effect.promise(() =>
            db.update(session).set({ expiresAt: dueForRefresh }).where(eq(session.userId, ada)),
          );
          yield* refresh(firstCookie);
          const [refreshed] = yield* sessionsOf(ada);
          const afterRefresh = yield* lookup.GetActor({ cookie: firstCookie });

          const secondCookie = yield* signIn("ada@example.test");
          const signedInAgain = yield* lookup.GetActor({ cookie: secondCookie });

          yield* Effect.promise(() =>
            db.update(session).set({ impersonatedBy: "user_owner" }).where(eq(session.userId, ada)),
          );
          const impersonated = yield* lookup.GetActor({ cookie: secondCookie });

          const startOf = (actor: typeof signedIn) =>
            actor?.sessionStartedAt === undefined ? null : DateTime.toEpochMillis(actor.sessionStartedAt);

          assert.deepStrictEqual(
            {
              signedIn: startOf(signedIn),
              refreshedLater: (refreshed?.expiresAt.getTime() ?? 0) > dueForRefresh.getTime(),
              afterRefresh: startOf(afterRefresh),
              signedInAgainLater: (startOf(signedInAgain) ?? 0) > (startOf(signedIn) ?? Number.POSITIVE_INFINITY),
              impersonated,
            },
            {
              signedIn: stored?.createdAt.getTime() ?? -1,
              refreshedLater: true,
              afterRefresh: stored?.createdAt.getTime() ?? -1,
              signedInAgainLater: true,
              impersonated: { userId: ada, role: "client", status: "created" },
            },
          );
        }),
      ),
    30_000,
  );
});

describe("DescribeAuthUser on Postgres through Better Auth's Drizzle adapter", () => {
  it.effect(
    "names a client by its id or its address in any case, a superadmin as not a client, and a stranger as missing",
    () =>
      onPostgres(
        Effect.gen(function* () {
          const { signUp, serve } = yield* harness;
          const ada = yield* signUp("ada@example.test", "client");
          const owner = yield* signUp("owner@example.test", "superadmin");
          const onboarding = yield* serve(Option.some(accountWriteKey));

          const email = (address: string) =>
            AuthUserTarget.cases.Email.make({ email: Redacted.make(EmailAddress.make(address)) });

          const id = (userId: string) => AuthUserTarget.cases.UserId.make({ userId });

          const described = yield* Effect.all(
            {
              clientById: onboarding.DescribeAuthUser({ target: id(ada), accountWriteKey }),
              clientByEmail: onboarding.DescribeAuthUser({ target: email("ADA@example.test"), accountWriteKey }),
              ownerByEmail: onboarding.DescribeAuthUser({ target: email("owner@example.test"), accountWriteKey }),
              strangerById: Effect.flip(onboarding.DescribeAuthUser({ target: id("user_unknown"), accountWriteKey })),
              strangerByEmail: Effect.flip(
                onboarding.DescribeAuthUser({ target: email("stranger@example.test"), accountWriteKey }),
              ),
            },
            { concurrency: 1 },
          );

          assert.deepStrictEqual(described, {
            clientById: { userId: ada, kind: "client" },
            clientByEmail: { userId: ada, kind: "client" },
            ownerByEmail: { userId: owner, kind: "not-client" },
            strangerById: AuthUserMissing.make({}),
            strangerByEmail: AuthUserMissing.make({}),
          });
        }),
      ),
  );
});
