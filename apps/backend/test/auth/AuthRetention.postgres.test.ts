import * as Alchemy from "alchemy";
import { betterAuth } from "better-auth";
import { eq, sql } from "drizzle-orm";
import * as DrizzlePg from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import * as Array from "effect/Array";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as String from "effect/String";
import { Pool } from "pg";

import { Database } from "@alchemy.run/better-auth";
import { assert, describe, it } from "@effect/vitest";

import { makeRedactingAuthLogger } from "@pourover/auth/AuthLogger";
import { makeAuthOptions } from "@pourover/auth/AuthOptions";
import { account, relations, session, user, verification } from "@pourover/db/schema";

import { authDatabase } from "../../src/auth/authDatabase.ts";
import { type RetentionAuth, runAuthRetention } from "../../src/auth/AuthRetention.ts";
import type { AuthRetentionPeriods } from "../../src/auth/RetentionPeriods.ts";
import { withLogLines } from "../support/withLogLines.ts";

const now = DateTime.makeUnsafe("2026-11-08T12:00:00Z");

const hoursAgo = (hours: number) => DateTime.toDateUtc(DateTime.subtractDuration(now, Duration.hours(hours)));

const unset: AuthRetentionPeriods = { expiredRowGrace: Option.none(), unverifiedSignUp: Option.none() };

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
  const magicLinks: globalThis.Array<string> = [];

  const instance = betterAuth({
    ...makeAuthOptions({
      mail: {
        sendMagicLink: ({ url: link }) => {
          magicLinks.push(link);

          return Promise.resolve();
        },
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

  const backdate = (userId: string, createdAt: Date) =>
    Effect.promise(() => db.update(user).set({ createdAt }).where(eq(user.id, userId)));

  const signUp = Effect.fnUntraced(function* (email: string, createdAt: Date) {
    const { user: created } = yield* Effect.promise(() =>
      instance.api.signUpEmail({ body: { name: "Sign Up", email, password: "correct horse battery staple" } }),
    );

    yield* backdate(created.id, createdAt);

    return created.id;
  });

  const invite = Effect.fnUntraced(function* (email: string, createdAt: Date) {
    const created = yield* Effect.promise(() =>
      context.internalAdapter.createUser({ name: "Invite", email }, { method: "admin" }),
    );

    yield* backdate(created.id, createdAt);

    return created.id;
  });

  const verify = (userId: string) =>
    Effect.promise(() => db.update(user).set({ emailVerified: true }).where(eq(user.id, userId)));

  const sessionFor = Effect.fnUntraced(function* (userId: string, expiresAt: Date) {
    const created = yield* Effect.promise(() => context.internalAdapter.createSession(userId, false));

    yield* Effect.promise(() => db.update(session).set({ expiresAt }).where(eq(session.id, created.id)));

    return created.id;
  });

  const link = (identifier: string, expiresAt: Date) =>
    Effect.promise(() => context.internalAdapter.createVerificationValue({ identifier, value: "{}", expiresAt }));

  const stored = Effect.gen(function* () {
    const users = yield* Effect.promise(() => db.select({ email: user.email }).from(user));
    const sessions = yield* Effect.promise(() => db.select({ id: session.id }).from(session));
    const accounts = yield* Effect.promise(() => db.select({ userId: account.userId }).from(account));
    const links = yield* Effect.promise(() => db.select({ identifier: verification.identifier }).from(verification));

    return {
      users: Array.sort(
        Array.map(users, ({ email }) => email),
        Order.String,
      ),
      sessions: Array.sort(
        Array.map(sessions, ({ id }) => id),
        Order.String,
      ),
      accounts: accounts.length,
      links: Array.sort(
        Array.map(links, ({ identifier }) => identifier),
        Order.String,
      ),
    };
  });

  // oxlint-disable-next-line effecttsgo/async-function -- also called from the fake Better Auth adapter's findMany below, which must return a Promise
  const claimByMagicLink = async (email: string) => {
    magicLinks.length = 0;
    await instance.api.signInMagicLink({ body: { email }, headers: new Headers() });
    const token = new URL(magicLinks[0] ?? "http://missing.test").searchParams.get("token") ?? "";
    await instance.api.magicLinkVerify({ query: { token }, headers: new Headers() });
  };

  const rowsOf = Effect.fnUntraced(function* (userId: string) {
    const verified = yield* Effect.promise(() =>
      db.select({ emailVerified: user.emailVerified }).from(user).where(eq(user.id, userId)),
    );

    const accounts = yield* Effect.promise(() =>
      db.select({ providerId: account.providerId }).from(account).where(eq(account.userId, userId)),
    );

    const sessions = yield* Effect.promise(() =>
      db.select({ id: session.id }).from(session).where(eq(session.userId, userId)),
    );

    return {
      verified: Array.map(verified, ({ emailVerified }) => emailVerified),
      accounts: accounts.length,
      sessions: sessions.length,
    };
  });

  const refuseUserDeletes = Effect.acquireRelease(
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        db.execute(
          sql`CREATE OR REPLACE FUNCTION retention_test_refuse_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic delete failure'; END $$`,
        ),
      );
      yield* Effect.promise(() =>
        db.execute(
          sql`CREATE OR REPLACE TRIGGER retention_test_refuse_delete BEFORE DELETE ON "user" FOR EACH ROW EXECUTE FUNCTION retention_test_refuse_delete()`,
        ),
      );
    }),
    () => Effect.promise(() => db.execute(sql`DROP TRIGGER IF EXISTS retention_test_refuse_delete ON "user"`)),
  );

  return {
    db,
    instance,
    auth: Effect.succeed(instance),
    signUp,
    invite,
    verify,
    sessionFor,
    link,
    stored,
    claimByMagicLink,
    rowsOf,
    refuseUserDeletes,
  };
}).pipe(Effect.provide([Path.layer]));

const retentionLines = (lines: ReadonlyArray<string>) =>
  Array.map(
    Array.filter(lines, (line) => String.includes("Auth retention")(line)),
    (line) =>
      Option.getOrNull(
        String.match(/level=\S+ message="[^"]+"|stage=\S+|sessions=\d+ verification=\d+ unverified=\d+/g)(line),
      ),
  );

const sweepWith = <R>(periods: AuthRetentionPeriods, auth: RetentionAuth<R>) =>
  withLogLines(runAuthRetention(auth, periods, now)).pipe(
    Effect.map(({ lines }) => Array.filter(lines, (line) => String.includes("Auth retention")(line))),
  );

describe("runAuthRetention on Postgres through Better Auth's Drizzle adapter", () => {
  it.effect(
    "deletes nothing while every period is None",
    () =>
      Effect.gen(function* () {
        const { auth, signUp, sessionFor, link, stored } = yield* harness;

        const abandoned = yield* signUp("abandoned@example.test", hoursAgo(24 * 365));
        yield* sessionFor(abandoned, hoursAgo(24 * 300));
        yield* link("expired-link", hoursAgo(24 * 300));

        const before = yield* stored;
        const lines = yield* sweepWith(unset, auth);
        const after = yield* stored;

        assert.deepStrictEqual(
          { lines, users: after.users, sessions: after.sessions.length, accounts: after.accounts, links: after.links },
          {
            lines: ['level=INFO message="Auth retention swept" sessions=0 verification=0 unverified=0'],
            users: ["abandoned@example.test"],
            sessions: 1,
            accounts: 1,
            links: ["expired-link"],
          },
        );
        assert.deepStrictEqual(after, before);
      }).pipe(Effect.scoped, Effect.provide([Alchemy.RuntimeContext.phantom])),
    30_000,
  );

  it.effect(
    "deletes sessions and links expired past the grace, and keeps those within it and live ones",
    () =>
      Effect.gen(function* () {
        const { auth, signUp, verify, sessionFor, link, stored } = yield* harness;

        const member = yield* signUp("member@example.test", hoursAgo(24 * 30));
        yield* verify(member);

        const pastGrace = yield* sessionFor(member, hoursAgo(2));
        const withinGrace = yield* sessionFor(member, hoursAgo(0.5));
        const live = yield* sessionFor(member, hoursAgo(-24 * 5));

        yield* link("past-grace", hoursAgo(2));
        yield* link("within-grace", hoursAgo(0.5));
        yield* link("live", hoursAgo(-1));

        const lines = yield* sweepWith({ ...unset, expiredRowGrace: Option.some(Duration.hours(1)) }, auth);
        const after = yield* stored;

        assert.deepStrictEqual(
          { lines, ...after },
          {
            lines: ['level=INFO message="Auth retention swept" sessions=1 verification=1 unverified=0'],
            users: ["member@example.test"],
            sessions: Array.sort([withinGrace, live], Order.String),
            accounts: 1,
            links: ["live", "within-grace"],
          },
        );
        assert.notInclude(after.sessions, pastGrace);
      }).pipe(Effect.scoped, Effect.provide([Alchemy.RuntimeContext.phantom])),
    30_000,
  );

  it.effect(
    "with no grace, deletes a session and a link expired one second ago, and keeps those expiring now or later",
    () =>
      Effect.gen(function* () {
        const { auth, signUp, verify, sessionFor, link, stored } = yield* harness;

        const member = yield* signUp("member@example.test", hoursAgo(24 * 30));
        yield* verify(member);

        const oneSecondAgo = DateTime.toDateUtc(DateTime.subtractDuration(now, Duration.seconds(1)));
        const atNow = DateTime.toDateUtc(now);
        const inOneSecond = DateTime.toDateUtc(DateTime.addDuration(now, Duration.seconds(1)));

        yield* sessionFor(member, oneSecondAgo);
        const expiringNow = yield* sessionFor(member, atNow);
        const expiringSoon = yield* sessionFor(member, inOneSecond);

        yield* link("expired-one-second-ago", oneSecondAgo);
        yield* link("expiring-now", atNow);
        yield* link("expiring-in-one-second", inOneSecond);

        const lines = yield* sweepWith({ ...unset, expiredRowGrace: Option.some(Duration.zero) }, auth);
        const after = yield* stored;

        assert.deepStrictEqual(
          { lines, sessions: after.sessions, links: after.links },
          {
            lines: ['level=INFO message="Auth retention swept" sessions=1 verification=1 unverified=0'],
            sessions: Array.sort([expiringNow, expiringSoon], Order.String),
            links: ["expiring-in-one-second", "expiring-now"],
          },
        );
      }).pipe(Effect.scoped, Effect.provide([Alchemy.RuntimeContext.phantom])),
    30_000,
  );

  it.effect(
    "deletes an old unverified self sign-up with its account and sessions, keeps young, invited and verified users, and finds nothing more on a second run",
    () =>
      Effect.gen(function* () {
        const { auth, signUp, invite, verify, sessionFor, stored } = yield* harness;

        const abandoned = yield* signUp("abandoned@example.test", hoursAgo(24 * 10));
        yield* sessionFor(abandoned, hoursAgo(-24));
        yield* signUp("young@example.test", hoursAgo(24));
        yield* invite("invited@example.test", hoursAgo(24 * 10));

        const verified = yield* signUp("verified@example.test", hoursAgo(24 * 10));
        yield* verify(verified);

        const periods = { ...unset, unverifiedSignUp: Option.some(Duration.days(7)) };
        const first = yield* sweepWith(periods, auth);
        const second = yield* sweepWith(periods, auth);
        const after = yield* stored;

        assert.deepStrictEqual(
          { first, second, ...after },
          {
            first: ['level=INFO message="Auth retention swept" sessions=0 verification=0 unverified=1'],
            second: ['level=INFO message="Auth retention swept" sessions=0 verification=0 unverified=0'],
            users: ["invited@example.test", "verified@example.test", "young@example.test"],
            sessions: [],
            accounts: 2,
            links: [],
          },
        );
      }).pipe(Effect.scoped, Effect.provide([Alchemy.RuntimeContext.phantom])),
    30_000,
  );

  it.effect(
    "pages past more than a page of old invites to reach a sign-up that sorts after them",
    () =>
      Effect.gen(function* () {
        const { db, auth, signUp, stored } = yield* harness;

        yield* Effect.promise(() =>
          db.insert(user).values(
            Array.makeBy(150, (index) => ({
              id: `000000-invite-${String.padStart(3, "0")(globalThis.String(index))}`,
              name: "Invite",
              email: `invite-${index}@example.test`,
              createdAt: hoursAgo(24 * 30),
            })),
          ),
        );
        yield* signUp("abandoned@example.test", hoursAgo(24 * 30));

        const lines = yield* sweepWith({ ...unset, unverifiedSignUp: Option.some(Duration.days(7)) }, auth);
        const after = yield* stored;

        assert.deepStrictEqual(
          { lines, users: after.users.length, abandoned: after.users.includes("abandoned@example.test") },
          {
            lines: ['level=INFO message="Auth retention swept" sessions=0 verification=0 unverified=1'],
            users: 150,
            abandoned: false,
          },
        );
      }).pipe(Effect.scoped, Effect.provide([Alchemy.RuntimeContext.phantom])),
    30_000,
  );

  it.effect(
    "keeps an old sign-up claimed by a magic link: it is verified and has no credential account left",
    () =>
      Effect.gen(function* () {
        const { auth, signUp, claimByMagicLink, rowsOf } = yield* harness;

        const claimed = yield* signUp("claimed@example.test", hoursAgo(24 * 10));
        yield* Effect.promise(() => claimByMagicLink("claimed@example.test"));

        const lines = yield* sweepWith({ ...unset, unverifiedSignUp: Option.some(Duration.days(7)) }, auth);
        const after = yield* rowsOf(claimed);

        assert.deepStrictEqual(
          { lines, ...after },
          {
            lines: ['level=INFO message="Auth retention swept" sessions=0 verification=0 unverified=0'],
            verified: [true],
            accounts: 0,
            sessions: 1,
          },
        );
      }).pipe(Effect.scoped, Effect.provide([Alchemy.RuntimeContext.phantom])),
    30_000,
  );

  it.effect(
    "keeps a sign-up that verifies by magic link after the sweep reads its page, with its new session",
    () =>
      Effect.gen(function* () {
        const { instance, signUp, claimByMagicLink, rowsOf } = yield* harness;

        const racing = yield* signUp("racing@example.test", hoursAgo(24 * 10));
        const real = yield* Effect.promise(() => instance.$context);

        const claimedAfterRead = Effect.succeed({
          $context: Promise.resolve({
            ...real,
            adapter: {
              ...real.adapter,
              // oxlint-disable-next-line effecttsgo/async-function -- fake of Better Auth's adapter findMany, which returns a Promise
              findMany: async (query: Parameters<typeof real.adapter.findMany>[0]) => {
                const rows = await real.adapter.findMany(query);
                await claimByMagicLink("racing@example.test");

                return rows;
              },
            },
          }),
        });

        const lines = yield* sweepWith({ ...unset, unverifiedSignUp: Option.some(Duration.days(7)) }, claimedAfterRead);
        const after = yield* rowsOf(racing);

        assert.deepStrictEqual(
          { lines, ...after },
          {
            lines: ['level=INFO message="Auth retention swept" sessions=0 verification=0 unverified=0'],
            verified: [true],
            accounts: 0,
            sessions: 1,
          },
        );
      }).pipe(Effect.scoped, Effect.provide([Alchemy.RuntimeContext.phantom])),
    30_000,
  );

  it.effect(
    "leaves a sign-up whole when its delete fails, and deletes it with its account and sessions on the next run",
    () =>
      Effect.gen(function* () {
        const { auth, signUp, sessionFor, rowsOf, refuseUserDeletes } = yield* harness;

        const abandoned = yield* signUp("abandoned@example.test", hoursAgo(24 * 10));
        yield* sessionFor(abandoned, hoursAgo(-24));

        const periods = { ...unset, unverifiedSignUp: Option.some(Duration.days(7)) };

        const failed = yield* Effect.scoped(
          Effect.gen(function* () {
            yield* refuseUserDeletes;

            return yield* withLogLines(runAuthRetention(auth, periods, now));
          }),
        );

        const afterFailure = yield* rowsOf(abandoned);
        const retried = yield* sweepWith(periods, auth);
        const afterRetry = yield* rowsOf(abandoned);

        assert.deepStrictEqual(
          { failed: retentionLines(failed.lines), afterFailure, retried, afterRetry },
          {
            failed: [['level=ERROR message="Auth retention failed"', "stage=user-delete"]],
            afterFailure: { verified: [false], accounts: 1, sessions: 1 },
            retried: ['level=INFO message="Auth retention swept" sessions=0 verification=0 unverified=1'],
            afterRetry: { verified: [], accounts: 0, sessions: 0 },
          },
        );
      }).pipe(Effect.scoped, Effect.provide([Alchemy.RuntimeContext.phantom])),
    30_000,
  );
});
