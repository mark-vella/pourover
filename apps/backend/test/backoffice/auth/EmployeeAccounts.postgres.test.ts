import * as Alchemy from "alchemy";
import { betterAuth } from "better-auth";
import { eq, sql } from "drizzle-orm";
import * as DrizzlePg from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import { Pool } from "pg";

import { Database } from "@alchemy.run/better-auth";
import { makeApiProxy } from "@alchemy.run/better-auth/ApiProxy";
import { Drizzle } from "@alchemy.run/better-auth/Drizzle";
import { assert, describe, it } from "@effect/vitest";

import { makeRedactingAuthLogger } from "@pourover/auth/AuthLogger";
import { makeAuthOptions } from "@pourover/auth/AuthOptions";
import { EmployeeAlreadyExists } from "@pourover/auth/BackofficeRpcs";
import { account, relations, session, user, verification } from "@pourover/db/schema";

import type { AccessAssertionService } from "../../../src/access/AccessAssertion.ts";
import type { BackofficeAccess } from "../../../src/access/BackofficeAccess.ts";
import { type BackofficeOperation, admitBackofficeOwner } from "../../../src/backoffice/auth/BackofficeAdmission.ts";
import { createEmployeeAccount } from "../../../src/backoffice/auth/EmployeeAccounts.ts";
import type { BackofficeCredentials } from "../../../src/backoffice/BackofficeCredentials.ts";
import { withLogLines } from "../../support/withLogLines.ts";

const ownerEmail = "owner@example.test";

const access: BackofficeAccess = {
  ownerEmail,
  application: { issuer: "https://pourover-test.cloudflareaccess.com", audience: String.repeat(64)("a") },
};

const signedOwner: AccessAssertionService = {
  verify: () => Effect.succeed({ subject: "access-owner", email: ownerEmail }),
};

const schema = { user, session, account, verification };

type Mail = { readonly kind: string; readonly email: string; readonly url: string };

const openAuth = Effect.fnUntraced(function* (
  connectionString: string,
  mail: globalThis.Array<Mail>,
  statementTimeout: number | undefined,
) {
  const pool = yield* Effect.acquireRelease(
    Effect.sync(
      () => new Pool({ connectionString, connectionTimeoutMillis: 2_000, statement_timeout: statementTimeout }),
    ),
    (opened) => Effect.promise(() => opened.end()),
  );

  const db = DrizzlePg.drizzle({ client: pool, relations });
  const built = yield* Layer.build(Drizzle(db, { provider: "pg", schema }));
  const database = Context.get(built, Database);
  const adapter = yield* database.runtime;
  const logger = yield* makeRedactingAuthLogger;

  const instance = betterAuth({
    ...makeAuthOptions({
      mail: {
        sendMagicLink: ({ email, url }) => Promise.resolve(void mail.push({ kind: "magic-link", email, url })),
        sendVerificationEmail: ({ email, url }) =>
          Promise.resolve(void mail.push({ kind: "verification", email, url })),
        sendPasswordReset: ({ email, url }) => Promise.resolve(void mail.push({ kind: "password-reset", email, url })),
      },
      logger,
    }),
    database: adapter,
    secret: "synthetic-secret-for-a-local-test-database",
    baseURL: "http://localhost:8787",
  });

  return { db, instance, auth: { api: makeApiProxy(Effect.succeed(instance)), auth: Effect.succeed(instance) } };
});

const harness = Effect.gen(function* () {
  const url = yield* Config.Redacted("POUROVER_TEST_POSTGRES_URL");
  const path = yield* Path.Path;
  const migrations = yield* path.fromFileUrl(new URL("../../../../../packages/db/migrations", import.meta.url));
  const mail: globalThis.Array<Mail> = [];
  const live = yield* openAuth(Redacted.value(url), mail, undefined);

  yield* Effect.promise(() => migrate(live.db, { migrationsFolder: migrations }));
  yield* Effect.promise(() => live.db.execute(sql`TRUNCATE "user", "verification" CASCADE`));
  yield* Effect.promise(() =>
    live.instance.api.signInMagicLink({ body: { email: ownerEmail }, headers: new Headers() }),
  );

  const link = new URL(mail[0]?.url ?? "");

  const verified = yield* Effect.promise(() =>
    live.instance.api.magicLinkVerify({
      query: { token: link.searchParams.get("token") ?? "" },
      headers: new Headers(),
      returnHeaders: true,
    }),
  );

  const ownerCookie = Function.pipe(
    verified.headers.getSetCookie(),
    Array.map((cookie) => String.split(cookie, ";")[0]),
    Array.join("; "),
  );

  yield* Effect.promise(() => live.db.update(user).set({ role: "superadmin" }).where(eq(user.email, ownerEmail)));

  mail.length = 0;

  const admit = (operation: BackofficeOperation, credentials: BackofficeCredentials) =>
    admitBackofficeOwner(signedOwner, Option.some(access), live.auth.api.getSession, operation, credentials);

  const request = (name: string, email: string) => ({
    accessAssertion: Redacted.make("synthetic-assertion"),
    cookie: Redacted.make(ownerCookie),
    name,
    email,
  });

  const rows = (email: string) =>
    Effect.promise(() =>
      live.db
        .select({
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
          emailVerified: user.emailVerified,
          status: user.status,
          banned: user.banned,
        })
        .from(user)
        .where(eq(user.email, email)),
    );

  const sideEffects = Effect.fnUntraced(function* (userId: string) {
    const accounts = yield* Effect.promise(() =>
      live.db.select({ id: account.id }).from(account).where(eq(account.userId, userId)),
    );

    const sessions = yield* Effect.promise(() =>
      live.db.select({ id: session.id }).from(session).where(eq(session.userId, userId)),
    );

    const verifications = yield* Effect.promise(() => live.db.select({ id: verification.id }).from(verification));

    return {
      accounts: accounts.length,
      sessions: sessions.length,
      verifications: verifications.length,
      mail: mail.length,
    };
  });

  return { url, live, admit, request, rows, sideEffects };
}).pipe(Effect.provide([Path.layer]));

const dropProbeRole = sql`DO $$ BEGIN IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'employee_probe') THEN DROP OWNED BY "employee_probe"; DROP ROLE "employee_probe"; END IF; END $$`;

const describeExit = <A extends { readonly userId: string }>(
  exit: Exit.Exit<A, Effect.Error<ReturnType<typeof createEmployeeAccount>>>,
) =>
  Exit.match(exit, {
    onSuccess: (value) => ({ outcome: "created", userId: value.userId }),
    onFailure: (cause) =>
      Option.match(Cause.findErrorOption(cause), {
        onSome: (error) => ({
          outcome: error._tag,
          userId: Schema.is(EmployeeAlreadyExists)(error) ? error.userId : null,
        }),
        onNone: () => {
          const defect = Cause.squash(cause);

          return { outcome: `defect ${defect instanceof Error ? defect.name : "unknown"}`, userId: null };
        },
      }),
  });

describe("CreateEmployeeAccount on Postgres through Better Auth's Drizzle adapter", () => {
  it.effect(
    "creates one passwordless, unverified client row with no other rows or mail, and answers a retry as a duplicate",
    () =>
      Effect.gen(function* () {
        const { live, admit, request, rows, sideEffects } = yield* harness;

        const created = yield* createEmployeeAccount(live.auth, admit, request("Ada Lovelace", "ada@example.test"));
        const stored = yield* rows("ada@example.test");
        const effects = yield* sideEffects(created.userId);

        const retried = yield* Effect.exit(
          createEmployeeAccount(live.auth, admit, request("Ada Lovelace", "ada@example.test")),
        );

        const afterRetry = yield* rows("ada@example.test");

        assert.deepStrictEqual(
          { created, stored, effects, retried: describeExit(retried), afterRetry },
          {
            created: {
              userId: created.userId,
              name: "Ada Lovelace",
              email: "ada@example.test",
              role: "client",
              emailVerified: false,
              status: "created",
            },
            stored: [
              {
                id: created.userId,
                name: "Ada Lovelace",
                email: "ada@example.test",
                role: "client",
                emailVerified: false,
                status: "created",
                banned: false,
              },
            ],
            effects: { accounts: 0, sessions: 0, verifications: 0, mail: 0 },
            retried: { outcome: "EmployeeAlreadyExists", userId: created.userId },
            afterRetry: stored,
          },
        );
      }).pipe(Effect.scoped, Effect.provide([Alchemy.RuntimeContext.phantom])),
    30_000,
  );

  it.effect(
    "answers a public signup's email, under another name, as a duplicate and leaves its row unchanged",
    () =>
      Effect.gen(function* () {
        const { live, admit, request, rows } = yield* harness;

        yield* Effect.promise(() =>
          live.instance.api.signUpEmail({
            body: { name: "Public Person", email: "public@example.test", password: "correct horse battery staple" },
          }),
        );
        const before = yield* rows("public@example.test");

        const answer = yield* Effect.exit(
          createEmployeeAccount(live.auth, admit, request("Someone Else", "public@example.test")),
        );

        const after = yield* rows("public@example.test");

        const actual = {
          answer: describeExit(answer),
          before: Array.map(before, ({ name, role }) => ({ name, role })),
          unchanged: after,
        };

        assert.deepStrictEqual(actual, {
          answer: { outcome: "EmployeeAlreadyExists", userId: before[0]?.id ?? "missing" },
          before: [{ name: "Public Person", role: "client" }],
          unchanged: before,
        });
      }).pipe(Effect.scoped, Effect.provide([Alchemy.RuntimeContext.phantom])),
    30_000,
  );

  it.effect(
    "lets exactly one of several concurrent creations of one address win, and answers the rest with its id",
    () =>
      Effect.gen(function* () {
        const { live, admit, request, rows } = yield* harness;
        const variants = ["race@example.test", "RACE@example.test", "Race@Example.test", "race@EXAMPLE.TEST"];

        const answers = yield* Effect.forEach(
          [...variants, ...variants],
          (email, index) =>
            Effect.exit(createEmployeeAccount(live.auth, admit, request(`Racer ${index}`, String.toLowerCase(email)))),
          { concurrency: "unbounded" },
        );

        const stored = yield* rows("race@example.test");
        const winner = stored[0]?.id ?? "missing";
        const outcomes = Array.map(answers, describeExit);

        const actual = {
          rows: stored.length,
          created: Array.filter(outcomes, ({ outcome }) => outcome === "created"),
          duplicates: Array.filter(outcomes, ({ outcome }) => outcome === "EmployeeAlreadyExists"),
        };

        assert.deepStrictEqual(actual, {
          rows: 1,
          created: [{ outcome: "created", userId: winner }],
          duplicates: Array.makeBy(7, () => ({ outcome: "EmployeeAlreadyExists", userId: winner })),
        });
      }).pipe(Effect.scoped, Effect.provide([Alchemy.RuntimeContext.phantom])),
    30_000,
  );

  it.effect(
    "keeps a different unique constraint a defect, and a cancelled insert unavailable, without leaking either",
    () =>
      Effect.gen(function* () {
        const { url, live, admit, request, rows } = yield* harness;

        yield* Effect.promise(() => live.db.execute(sql`CREATE UNIQUE INDEX "user_name_probe" ON "user" ("name")`));
        yield* createEmployeeAccount(live.auth, admit, request("Shared Name", "first@example.test"));

        const otherConstraint = yield* createEmployeeAccount(
          live.auth,
          admit,
          request("Shared Name", "second@example.test"),
        ).pipe(Effect.exit, withLogLines);

        const secondRows = yield* rows("second@example.test");

        yield* Effect.promise(() => live.db.execute(sql`DROP INDEX "user_name_probe"`));

        yield* Effect.promise(() =>
          live.db.execute(
            sql`CREATE FUNCTION "slow_user_insert"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(2); RETURN NEW; END $$`,
          ),
        );
        yield* Effect.promise(() =>
          live.db.execute(
            sql`CREATE TRIGGER "slow_user_insert" BEFORE INSERT ON "user" FOR EACH ROW EXECUTE FUNCTION "slow_user_insert"()`,
          ),
        );

        const impatient = yield* openAuth(Redacted.value(url), [], 500);

        const outage = yield* createEmployeeAccount(
          impatient.auth,
          admit,
          request("Grace Hopper", "grace@example.test"),
        ).pipe(Effect.exit, withLogLines);

        const graceRows = yield* rows("grace@example.test");

        yield* Effect.promise(() => live.db.execute(sql`DROP TRIGGER "slow_user_insert" ON "user"`));
        yield* Effect.promise(() => live.db.execute(sql`DROP FUNCTION "slow_user_insert"()`));

        const lines = [...otherConstraint.lines, ...outage.lines];
        const logged = Array.join(lines, "\n");

        const actual = {
          otherConstraint: describeExit(otherConstraint.result),
          secondRows: secondRows.length,
          outage: describeExit(outage.result),
          graceRows: graceRows.length,
          lines: Array.map(lines, (line) => String.replace(/ error=.*$/u, "")(line)),
          leaked: Array.filter(["second@example", "grace@example", "insert into", "Shared Name"], (text) =>
            String.includes(text)(logged),
          ),
        };

        assert.deepStrictEqual(actual, {
          otherConstraint: { outcome: "defect EmployeeCreationDefect", userId: null },
          secondRows: 0,
          outage: { outcome: "EmployeeCreationUnavailable", userId: null },
          graceRows: 0,
          lines: [
            'level=ERROR message="Employee account creation failed" message=<redacted> operation=CreateEmployeeAccount stage=defect',
            'level=ERROR message="Employee account creation failed" message=<redacted> operation=CreateEmployeeAccount stage=create',
          ],
          leaked: [],
        });
      }).pipe(Effect.scoped, Effect.provide([Alchemy.RuntimeContext.phantom])),
    30_000,
  );

  it.effect(
    "answers a role that may not insert users as unavailable, writes nothing and leaks neither the input nor the role's password",
    () =>
      Effect.gen(function* () {
        const { url, live, admit, request, rows } = yield* harness;
        const rolePassword = "probe-password-sentinel";

        yield* Effect.promise(() => live.db.execute(dropProbeRole));
        yield* Effect.promise(() =>
          live.db.execute(sql`CREATE ROLE "employee_probe" LOGIN PASSWORD 'probe-password-sentinel'`),
        );
        yield* Effect.promise(() =>
          live.db.execute(sql`GRANT SELECT ON ALL TABLES IN SCHEMA public TO "employee_probe"`),
        );

        const target = new URL(Redacted.value(url));
        target.username = "employee_probe";
        target.password = rolePassword;
        const readOnly = yield* openAuth(target.href, [], undefined);

        const refused = yield* createEmployeeAccount(
          readOnly.auth,
          admit,
          request("Read Only", "readonly@example.test"),
        ).pipe(Effect.exit, withLogLines);

        const stored = yield* rows("readonly@example.test");

        yield* Effect.promise(() => live.db.execute(dropProbeRole));

        const logged = Array.join(refused.lines, "\n");

        const actual = {
          answer: describeExit(refused.result),
          rows: stored.length,
          lines: Array.map(refused.lines, (line) => String.replace(/ error=.*$/u, "")(line)),
          leaked: Array.filter([rolePassword, "readonly@example", "Read Only", "insert into"], (text) =>
            String.includes(text)(logged),
          ),
        };

        assert.deepStrictEqual(actual, {
          answer: { outcome: "EmployeeCreationUnavailable", userId: null },
          rows: 0,
          lines: [
            'level=ERROR message="Employee account creation failed" message=<redacted> operation=CreateEmployeeAccount stage=create',
          ],
          leaked: [],
        });
      }).pipe(Effect.scoped, Effect.provide([Alchemy.RuntimeContext.phantom])),
    30_000,
  );

  it.effect(
    "tells an admission store outage apart from Better Auth's own session read failing after admission, and writes nothing in either",
    () =>
      Effect.gen(function* () {
        const { live, admit, request, rows } = yield* harness;
        const unreachable = yield* openAuth("postgres://postgres@127.0.0.1:1/postgres", [], undefined);

        const admitUnreachable = (operation: BackofficeOperation, credentials: BackofficeCredentials) =>
          admitBackofficeOwner(
            signedOwner,
            Option.some(access),
            unreachable.auth.api.getSession,
            operation,
            credentials,
          );

        const admission = yield* Effect.exit(
          createEmployeeAccount(live.auth, admitUnreachable, request("First Read", "first-read@example.test")),
        );

        const secondRead = yield* Effect.exit(
          createEmployeeAccount(unreachable.auth, admit, request("Second Read", "second-read@example.test")),
        );

        const stored = yield* Effect.all([rows("first-read@example.test"), rows("second-read@example.test")], {
          concurrency: 1,
        });

        const actual = {
          admission: describeExit(admission),
          secondRead: describeExit(secondRead),
          rows: Array.map(stored, Array.length),
        };

        assert.deepStrictEqual(actual, {
          admission: { outcome: "BackofficeUnavailable", userId: null },
          secondRead: { outcome: "BackofficeUnauthorized", userId: null },
          rows: [0, 0],
        });
      }).pipe(Effect.scoped, Effect.provide([Alchemy.RuntimeContext.phantom])),
    30_000,
  );
});
