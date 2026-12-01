import * as Alchemy from "alchemy";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { InMemoryService } from "alchemy/State/InMemoryState";
import type { ResourceState } from "alchemy/State/ResourceState";
import { State } from "alchemy/State/State";
import { type SQL, sql } from "drizzle-orm";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Planetscale from "@alchemy.run/planetscale";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";

import { type AuthGrantPolicy, type Grant, authGrantPolicy } from "@pourover/backend/auth/AuthGrantPolicy";
import { AuthHyperdrive } from "@pourover/backend/auth/AuthHyperdrive";
import {
  AuthRuntimeGrants,
  AuthRuntimeGrantsProvider,
  GrantConflict,
  GrantVerificationFailed,
  releaseUnattributed,
  verifyGrants,
} from "@pourover/backend/auth/AuthRuntimeGrants";
import { authRuntimeGrantsFor } from "@pourover/backend/auth/authRuntimeGrantsFor";
import {
  GrantAdminConnection,
  type GrantAdminConnectionService,
  GrantCleanupFailed,
  GrantTargetMissing,
} from "@pourover/backend/auth/GrantAdminConnection";
import { GrantSqlFailed, withSession } from "@pourover/backend/auth/GrantSql";

import { platformProviders, providers as stackProviders } from "../../src/providers.ts";

const adminUrl = Config.Redacted("AUTH_GRANTS_LOCAL_ADMIN_URL");

const localUrl = (admin: Redacted.Redacted, user: string) => {
  const url = new URL(Redacted.value(admin));

  url.username = user;
  url.password = `${user}-pw`;
  url.searchParams.set("sslmode", "disable");

  return Redacted.make(url.toString());
};

const principals = new Map([
  ["local-a", "grants_runtime_a"],
  ["local-b", "grants_runtime_b"],
  ["local-c", "grants_runtime_c"],
  ["local-d", "grants_runtime_d"],
  ["local-e", "grants_runtime_e"],
  ["local-f", "grants_runtime_f"],
  ["local-g", "grants_runtime_g"],
  ["local-h", "grants_runtime_h"],
  ["local-i", "grants_runtime_i"],
]);

const target = { organization: "local", database: "local", branch: "main" };

const adminCleanupFails = Ref.makeUnsafe(false);

type AdminHold = { readonly reached: Deferred.Deferred<void>; readonly release: Deferred.Deferred<void> };

const adminHold = Ref.makeUnsafe(Option.none<AdminHold>());

const awaitHold = Ref.get(adminHold).pipe(
  Effect.flatMap(
    Option.match({
      onNone: () => Effect.void,
      onSome: ({ reached, release }) =>
        Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(release))),
    }),
  ),
);

const localAdmin = (url: Redacted.Redacted): GrantAdminConnectionService => ({
  principalOf: ({ roleId }) =>
    Effect.fromOption(Option.fromNullishOr(principals.get(roleId))).pipe(
      Effect.mapError(() => GrantTargetMissing.make({ roleId, reason: "role not found" })),
    ),
  withAdmin: ({ use }) =>
    awaitHold.pipe(
      Effect.andThen(withSession("local administrator", url, use)),
      Effect.tap(() =>
        Ref.get(adminCleanupFails).pipe(
          Effect.flatMap((fails) =>
            fails
              ? Effect.fail(GrantCleanupFailed.make({ adminId: "local", expiresAt: null, observation: "injected" }))
              : Effect.void,
          ),
        ),
      ),
    ),
});

const LocalAdmin = Layer.effect(GrantAdminConnection, Effect.map(adminUrl, localAdmin));

type ConsumerProps = { user: string };

type Consumer = Resource<"GrantsLocal.Consumer", ConsumerProps, { user: string }>;

const Consumer = Resource<Consumer>("GrantsLocal.Consumer");

const consumed = Ref.makeUnsafe<ReadonlyArray<string>>([]);

const ConsumerProvider = Provider.succeed(Consumer, {
  reconcile: ({ news }) => Ref.update(consumed, (users) => [...users, news.user]).pipe(Effect.as({ user: news.user })),
  delete: () => Effect.void,
  read: ({ output }) => Effect.succeed(output),
});

const stateRecord: globalThis.Record<string, globalThis.Record<string, globalThis.Record<string, ResourceState>>> = {};

const failTerminalWrite = Ref.makeUnsafe(false);

const FaultyState = Layer.effect(
  State,
  Effect.succeed(
    Effect.gen(function* () {
      const service = yield* InMemoryService(stateRecord);

      const set: typeof service.set = (request) =>
        Ref.get(failTerminalWrite).pipe(
          Effect.flatMap((fail) =>
            fail && String.endsWith("Grants")(request.fqn) && ["created", "updated"].includes(request.value.status)
              ? Effect.die("state write lost after commit")
              : service.set(request),
          ),
        );

      return { ...service, set };
    }),
  ),
);

const origin = (user: string) => ({
  scheme: "postgres" as const,
  host: "127.0.0.1",
  port: 55432,
  database: "postgres",
  user,
  password: Redacted.make("unused"),
});

class MigrationFailed extends Schema.TaggedError<MigrationFailed, { readonly brand: unique symbol }>()(
  "GrantsLocal.MigrationFailed",
  {},
) {}

const migrationFails = Ref.makeUnsafe(false);

// A stand-in for the migrated PlanetScale branch: each `migrations` value is one revision of the migration files, and
// its hashes are recorded only when the run succeeds, as `@alchemy.run/planetscale` records `migrationsHashes`.
// Like the real provider for an update that does not rename, it keeps the branch's identity stable
// (`@alchemy.run/planetscale` `Branch.ts:262-283`), so a migration change alone does not move the role.
const LocalBranch = Provider.succeed(Planetscale.PostgresBranch, {
  stables: ["organization", "database", "name"],
  reconcile: ({ news }) =>
    Ref.get(migrationFails).pipe(
      Effect.flatMap((fails) =>
        fails
          ? Effect.fail(MigrationFailed.make({}))
          : Effect.succeed({
              name: "main",
              organization: "local",
              database: "local",
              parentBranch: "main",
              production: false,
              createdAt: "2026-11-02T00:00:00.000Z",
              updatedAt: "2026-11-02T00:00:00.000Z",
              htmlUrl: "https://planetscale.invalid/local",
              region: { slug: "local" },
              migrationsDir: undefined,
              migrationsTable: undefined,
              // oxlint-disable-next-line effecttsgo/global-json -- the fake provider fingerprints the optional `news.migrations` by `JSON.stringify`'s text, whose `undefined` result a JSON codec rejects
              migrationsHashes: { "migration.sql": `hash of ${JSON.stringify(news.migrations)}` },
              importHashes: {},
              desiredReplicas: undefined,
              hasReplicas: undefined,
              hasReadOnlyReplicas: undefined,
            }),
      ),
    ),
  delete: () => Effect.void,
  read: ({ output }) => Effect.succeed(output),
});

type LocalLogin = { readonly id: string; readonly principal: string; readonly login: Redacted.Redacted };

const localLogin = Ref.makeUnsafe<LocalLogin>({
  id: "local-e",
  principal: "grants_runtime_e",
  login: Redacted.make(""),
});

// Keeps `id` stable across updates, as the real provider does (`@alchemy.run/planetscale`
// `Postgres/PostgresRole.ts:195`).
const LocalRole = Provider.succeed(Planetscale.PostgresRole, {
  stables: ["id"],
  diff: ({ output }) =>
    Ref.get(localLogin).pipe(
      Effect.map(({ id }) => (output === undefined || output.id === id ? undefined : ({ action: "replace" } as const))),
    ),
  reconcile: ({ news }) =>
    Ref.get(localLogin).pipe(
      Effect.map(({ id, principal, login }) => ({
        id,
        name: "auth-runtime",
        expiresAt: null,
        host: "127.0.0.1",
        username: principal,
        password: Redacted.make("unused"),
        database: "local",
        databaseName: "postgres",
        origin: origin(principal),
        pooledOrigin: origin(principal),
        privateHost: "",
        privateConnectionServiceName: "",
        connectionUrl: login,
        connectionUrlPooled: login,
        inheritedRoles: Array.isArray(news.inheritedRoles) ? [...news.inheritedRoles] : [],
        withReplication: false,
        successor: "postgres",
        organization: "local",
        branch: "main",
        ttl: null,
      })),
    ),
  delete: () => Effect.void,
  read: ({ output }) => Effect.succeed(output),
});

const LocalDatabase = Provider.succeed(Planetscale.PostgresDatabase, {
  stables: ["id", "organization", "name"],
  reconcile: ({ news }) =>
    Ref.get(migrationFails).pipe(
      Effect.flatMap((fails) =>
        fails
          ? Effect.fail(MigrationFailed.make({}))
          : Effect.succeed({
              id: "local-database",
              name: "local",
              organization: "local",
              state: "ready",
              defaultBranch: "main",
              plan: "local",
              createdAt: "2026-11-02T00:00:00.000Z",
              updatedAt: "2026-11-02T00:00:00.000Z",
              htmlUrl: "https://planetscale.invalid/local",
              region: { slug: "local" },
              clusterSize: news.clusterSize,
              migrationsDir: undefined,
              migrationsTable: undefined,
              // oxlint-disable-next-line effecttsgo/global-json -- the fake provider fingerprints the optional `news.migrations` by `JSON.stringify`'s text, whose `undefined` result a JSON codec rejects
              migrationsHashes: { "migration.sql": `hash of ${JSON.stringify(news.migrations)}` },
              importHashes: {},
              arch: "x86" as const,
              requireApprovalForDeploy: false,
              restrictBranchRegion: false,
              productionBranchWebConsole: false,
              deletionProtection: false,
            }),
      ),
    ),
  delete: () => Effect.void,
  read: ({ output }) => Effect.succeed(output),
});

const LocalPlanetscale = Layer.effect(
  Planetscale.Providers,
  Provider.collection([Planetscale.PostgresDatabase, Planetscale.PostgresBranch, Planetscale.PostgresRole]),
).pipe(Layer.provide(Layer.mergeAll(LocalDatabase, LocalBranch, LocalRole)));

const LocalCloudflare = Layer.effect(
  Cloudflare.Providers,
  Provider.collection([Cloudflare.Hyperdrive.Connection]),
).pipe(Layer.provide(Cloudflare.Hyperdrive.ProviderLocal()));

const providers = Layer.mergeAll(
  AuthRuntimeGrantsProvider.pipe(Layer.provide(LocalAdmin), Layer.orDie),
  ConsumerProvider,
  LocalPlanetscale,
  LocalCloudflare,
);

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: FaultyState,
  stage: "grantslocal",
});

const runtimeRoles = [...principals.values()];

const fixture = beforeAll(
  Effect.gen(function* () {
    const admin = yield* adminUrl;
    const fs = yield* FileSystem.FileSystem;

    const migrations = yield* Effect.forEach(
      ["20261022071851_migration", "20261026074140_migration"],
      (dir) => fs.readFileString(`../../packages/db/migrations/${dir}/migration.sql`),
      { concurrency: 1 },
    );

    yield* withSession(
      "fixture",
      admin,
      Effect.fnUntraced(function* (session) {
        yield* session.rows("reset", sql`drop schema public cascade`);
        yield* session.rows("schema", sql`create schema public authorization pg_database_owner`);
        yield* session.rows("schema usage", sql`grant usage on schema public to public`);
        yield* session.rows("exposure schemas", sql`drop schema if exists g1_defaults, g1_owned, g1_external cascade`);

        for (const role of [...runtimeRoles, "g1_group"]) {
          yield* session.rows("drop owned", sql`drop owned by ${sql.identifier(role)}`).pipe(Effect.ignore);
          yield* session.rows("drop role", sql`drop role if exists ${sql.identifier(role)}`);
        }

        for (const role of runtimeRoles) {
          yield* session.rows(
            "create role",
            sql`create role ${sql.identifier(role)} login password ${sql.raw(`'${role}-pw'`)}`,
          );
        }

        yield* session.rows("group role", sql`create role g1_group nologin`);

        for (const file of migrations) {
          for (const statement of String.split(file, "--> statement-breakpoint")) {
            yield* session.rows("migration", sql.raw(statement));
          }
        }

        yield* session.rows("history", sql`create table "__alchemy_migrations" (id serial primary key, name text)`);
      }),
    );

    return {
      admin,
      loginA: localUrl(admin, "grants_runtime_a"),
      loginB: localUrl(admin, "grants_runtime_b"),
      loginC: localUrl(admin, "grants_runtime_c"),
      loginD: localUrl(admin, "grants_runtime_d"),
      loginE: localUrl(admin, "grants_runtime_e"),
      loginF: localUrl(admin, "grants_runtime_f"),
      loginG: localUrl(admin, "grants_runtime_g"),
      loginH: localUrl(admin, "grants_runtime_h"),
      loginI: localUrl(admin, "grants_runtime_i"),
    };
  }),
  { timeout: 60_000 },
);

type Declared = { readonly roleId: string; readonly policy: AuthGrantPolicy; readonly schemaRevision: string };

const stackOf = (login: Redacted.Redacted, declared: Declared, name = "PouroverGrantsLocal") =>
  Alchemy.Stack(
    name,
    { providers, state: FaultyState },
    Effect.gen(function* () {
      const principal = principals.get(declared.roleId) ?? "unknown";

      const grants = yield* AuthRuntimeGrants("AuthRuntimeGrants", {
        target,
        role: { id: declared.roleId, connectionUrl: login, origin: origin(principal), pooledOrigin: origin(principal) },
        policy: declared.policy,
        schemaRevision: { migration: declared.schemaRevision },
      });

      const consumer = yield* Consumer("Consumer", { user: grants.origin.user });

      return { managed: grants.managed, consumer: consumer.user };
    }),
  );

const withoutPrivileges = (removed: ReadonlyArray<string>): AuthGrantPolicy => ({
  ...authGrantPolicy,
  allowed: Array.map(authGrantPolicy.allowed, (entry) => ({
    ...entry,
    privileges: Array.filter(entry.privileges, (privilege) => !removed.includes(`${entry.relation}/${privilege}`)),
  })),
});

const full: Declared = { roleId: "local-a", policy: authGrantPolicy, schemaRevision: "r1" };

const RolledBack = Schema.Literal("rolled back");

const attempt = (login: Redacted.Redacted, statement: SQL) =>
  withSession("runtime", login, (session) =>
    session.transaction(session.rows("attempt", statement).pipe(Effect.andThen(Effect.fail("rolled back" as const)))),
  ).pipe(
    Effect.as("ran"),
    Effect.catch((error) =>
      Effect.succeed(Schema.is(RolledBack)(error) ? "ran" : (error.sqlstate ?? error.errorClass)),
    ),
  );

const asAdmin = (admin: Redacted.Redacted, statement: SQL) =>
  withSession("admin", admin, (session) => session.rows("admin", statement));

const verifyA = (login: Redacted.Redacted) =>
  verifyGrants(
    { connectionUrl: login, principal: "grants_runtime_a" },
    authGrantPolicy,
    managedOf(authGrantPolicy),
  ).pipe(
    Effect.as(["verified"]),
    Effect.catchTag("AuthRuntimeGrants.VerificationFailed", (failure) => Effect.succeed(failure.findings)),
  );

const managedOf = (policy: AuthGrantPolicy): ReadonlyArray<Grant> =>
  Array.flatMap(policy.allowed, ({ relation, privileges }) =>
    Array.map(privileges, (privilege) => ({ relation, privilege })),
  );

const WithFindings = Schema.Union([GrantConflict, GrantVerificationFailed]);

const failureOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isSuccess(exit)
    ? "succeeded"
    : Option.getOrElse(
        Option.map(Exit.findErrorOption(exit), (error) =>
          Option.match(Schema.decodeUnknownOption(WithFindings)(error), {
            onSome: ({ _tag, findings }) => `${_tag} ${Array.join(findings, " ")}`,
            onNone: () =>
              Option.match(Schema.decodeUnknownOption(GrantSqlFailed)(error), {
                onSome: ({ _tag, sqlstate }) => `${_tag} ${globalThis.String(sqlstate)}`,
                onNone: () =>
                  Predicate.hasProperty(error, "_tag") && Predicate.isString(error._tag) ? error._tag : "untagged",
              }),
          }),
        ),
        () => "defect",
      );

test(
  "initial deploy grants exact CRUD on all four auth tables, then an unchanged deploy changes nothing",
  Effect.gen(function* () {
    const { loginA } = yield* fixture;

    const first = yield* deploy(stackOf(loginA, full));

    expect(first.managed.length).toBe(16);
    expect(first.consumer).toBe("grants_runtime_a");

    const crud = yield* withSession(
      "runtime A",
      loginA,
      Effect.fnUntraced(function* (session) {
        yield* session.rows(
          "user",
          sql`insert into "user" (id, name, email) values ('u1', 'Probe', 'p@example.invalid')`,
        );
        yield* session.rows(
          "session",
          sql`insert into "session" (id, "expiresAt", token, "userId")
          values ('s1', now() + interval '1 hour', 't1', 'u1')`,
        );
        yield* session.rows(
          "account",
          sql`insert into "account" (id, "accountId", "providerId", "userId")
          values ('a1', 'acc', 'credential', 'u1')`,
        );
        yield* session.rows(
          "verification",
          sql`insert into "verification" (id, identifier, value, "expiresAt")
          values ('v1', 'probe', 'value', now() + interval '1 hour')`,
        );
        yield* session.rows("update user", sql`update "user" set name = 'Changed' where id = 'u1'`);
        yield* session.rows("update session", sql`update "session" set token = 't2' where id = 's1'`);
        yield* session.rows("update account", sql`update "account" set "accountId" = 'acc2' where id = 'a1'`);
        yield* session.rows("update verification", sql`update "verification" set value = 'v2' where id = 'v1'`);

        const read = yield* session.rows(
          "select",
          sql`select u.name, s.token, a."accountId" as account, v.value from "user" u
            join "session" s on s."userId" = u.id join "account" a on a."userId" = u.id
            cross join "verification" v where u.id = 'u1' and v.id = 'v1'`,
        );

        yield* session.rows("delete verification", sql`delete from "verification" where id = 'v1'`);
        yield* session.rows("delete account", sql`delete from "account" where id = 'a1'`);
        yield* session.rows("delete session", sql`delete from "session" where id = 's1'`);
        yield* session.rows("delete user", sql`delete from "user" where id = 'u1'`);

        const left = yield* session.rows(
          "left",
          sql`select (select count(*) from "user")::int + (select count(*) from "session")::int
            + (select count(*) from "account")::int + (select count(*) from "verification")::int as rows`,
        );

        return { read, left };
      }),
    );

    expect(crud).toEqual({
      read: [{ name: "Changed", token: "t2", account: "acc2", value: "v2" }],
      left: [{ rows: 0 }],
    });
    const historyRead = yield* attempt(loginA, sql`select * from "__alchemy_migrations"`);
    expect(historyRead).toBe("42501");
    const sequenceAdvance = yield* attempt(loginA, sql`select nextval('__alchemy_migrations_id_seq')`);
    expect(sequenceAdvance).toBe("42501");
    const truncation = yield* attempt(loginA, sql`truncate "verification"`);
    expect(truncation).toBe("42501");
    const alteration = yield* attempt(loginA, sql`alter table "user" add column g1 text`);
    expect(alteration).toBe("42501");
    const creation = yield* attempt(loginA, sql`create table public.g1_created (id text)`);
    expect(creation).toBe("42501");

    const second = yield* deploy(stackOf(loginA, full));

    expect(second.managed.length).toBe(16);
    const consumers = yield* Ref.get(consumed);
    expect(consumers).toEqual(["grants_runtime_a"]);
  }),
  { timeout: 120_000 },
);

test(
  "a removed policy grant is revoked and stays refused",
  Effect.gen(function* () {
    const { loginA } = yield* fixture;

    const deployed = yield* deploy(stackOf(loginA, { ...full, policy: withoutPrivileges(["verification/UPDATE"]) }));

    expect(deployed.managed.length).toBe(15);
    const removedUpdate = yield* attempt(loginA, sql`update "verification" set value = 'x' where id = 'none'`);
    expect(removedUpdate).toBe("42501");
    const keptSelect = yield* attempt(loginA, sql`select 1 from "verification" limit 0`);
    expect(keptSelect).toBe("ran");

    yield* deploy(stackOf(loginA, full));
  }),
  { timeout: 120_000 },
);

test(
  "manual drift fails the read-only verifier, survives an unchanged deploy, and a schema-only change repairs it",
  Effect.gen(function* () {
    const { admin, loginA } = yield* fixture;

    yield* asAdmin(admin, sql`revoke delete on "session" from grants_runtime_a`);

    const drifted = yield* verifyA(loginA);
    expect(drifted).toEqual(["MissingGrants:session/DELETE"]);

    yield* deploy(stackOf(loginA, full));

    const deleteAfterUnchanged = yield* attempt(loginA, sql`delete from "session" where id = 'none'`);
    expect(deleteAfterUnchanged).toBe("42501");

    yield* deploy(stackOf(loginA, { ...full, schemaRevision: "r2" }));

    const deleteAfterRevision = yield* attempt(loginA, sql`delete from "session" where id = 'none'`);
    expect(deleteAfterRevision).toBe("ran");
    const repaired = yield* verifyA(loginA);
    expect(repaired).toEqual(["verified"]);
  }),
  { timeout: 120_000 },
);

const exposures: ReadonlyArray<{
  readonly name: string;
  readonly apply: SQL;
  readonly undo: SQL;
  readonly findings: ReadonlyArray<string>;
}> = [
  {
    name: "inherited membership",
    apply: sql`grant g1_group to grants_runtime_a`,
    undo: sql`revoke g1_group from grants_runtime_a`,
    findings: ["Membership:g1_group"],
  },
  {
    name: "SET-only membership",
    apply: sql`grant g1_group to grants_runtime_a with inherit false, set true`,
    undo: sql`revoke g1_group from grants_runtime_a`,
    findings: ["Membership:g1_group"],
  },
  {
    name: "elevated attribute",
    apply: sql`alter role grants_runtime_a createdb`,
    undo: sql`alter role grants_runtime_a nocreatedb`,
    findings: ["ElevatedPrincipal:createdb"],
  },
  {
    name: "object ownership",
    apply: sql`create schema g1_owned authorization grants_runtime_a`,
    undo: sql`drop schema g1_owned`,
    findings: ["ElevatedPrincipal:owns objects", "OutsideScope:g1_owned/CREATE"],
  },
  {
    name: "default privileges",
    apply: sql`alter default privileges in schema g1_defaults grant select on tables to grants_runtime_a`,
    undo: sql`alter default privileges in schema g1_defaults revoke select on tables from grants_runtime_a`,
    findings: ["ElevatedPrincipal:default privileges"],
  },
  {
    name: "column grant",
    apply: sql`grant select (id) on "__alchemy_migrations" to grants_runtime_a`,
    undo: sql`revoke select (id) on "__alchemy_migrations" from grants_runtime_a`,
    findings: ["ElevatedPrincipal:column privileges", "EffectiveUnexpected:__alchemy_migrations/SELECT"],
  },
  {
    name: "grant option",
    apply: sql`grant select on "user" to grants_runtime_a with grant option`,
    undo: sql`revoke grant option for select on "user" from grants_runtime_a`,
    findings: ["GrantOption:user/SELECT"],
  },
  {
    name: "schema CREATE",
    apply: sql`grant create on schema public to grants_runtime_a`,
    undo: sql`revoke create on schema public from grants_runtime_a`,
    findings: ["ElevatedPrincipal:schema CREATE"],
  },
  {
    name: "unexpected view",
    apply: sql`create view public.g1_view as select 1 as one`,
    undo: sql`drop view public.g1_view`,
    findings: ["Unclassified:g1_view"],
  },
  {
    name: "unexpected sequence",
    apply: sql`create sequence public.g1_sequence`,
    undo: sql`drop sequence public.g1_sequence`,
    findings: ["Unclassified:g1_sequence"],
  },
  {
    name: "PUBLIC table access",
    apply: sql`grant select on "__alchemy_migrations" to public`,
    undo: sql`revoke select on "__alchemy_migrations" from public`,
    findings: ["PublicAccess:__alchemy_migrations/SELECT", "EffectiveUnexpected:__alchemy_migrations/SELECT"],
  },
  {
    name: "security-definer routine",
    apply: sql`create function public.g1_definer() returns int language sql security definer as 'select 1'`,
    undo: sql`drop function public.g1_definer()`,
    findings: ["SecurityDefiner:public.g1_definer()"],
  },
];

test(
  "every access path beyond the table ACL fails the verifier and refuses a deploy",
  Effect.gen(function* () {
    const { admin, loginA } = yield* fixture;
    const before = yield* Ref.get(consumed);

    yield* asAdmin(admin, sql`create schema g1_defaults`);

    const outcomes = yield* Effect.forEach(
      exposures,
      ({ name, apply, undo }) =>
        Effect.gen(function* () {
          yield* asAdmin(admin, apply);

          const verified = yield* verifyA(loginA);
          const deployed = yield* Effect.exit(deploy(stackOf(loginA, { ...full, schemaRevision: `exposure ${name}` })));

          return { name, verified, deployed: failureOf(deployed) };
        }).pipe(Effect.ensuring(asAdmin(admin, undo).pipe(Effect.orDie))),
      { concurrency: 1 },
    );

    yield* asAdmin(admin, sql`drop schema g1_defaults`);

    expect(outcomes).toEqual(
      Array.map(exposures, ({ name, findings }) => ({
        name,
        verified: findings,
        deployed: `AuthRuntimeGrants.Conflict ${Array.join(findings, " ")}`,
      })),
    );
    const consumersAfter = yield* Ref.get(consumed);
    expect(consumersAfter).toEqual(before);
    const verifiedAfter = yield* verifyA(loginA);
    expect(verifiedAfter).toEqual(["verified"]);
  }),
  { timeout: 240_000 },
);

const readAs = (login: Redacted.Redacted, statement: SQL) =>
  withSession("runtime", login, (session) => session.rows("read", statement)).pipe(
    Effect.catch((error) => Effect.succeed(error.sqlstate ?? error.errorClass)),
  );

const Held = Schema.Tuple([Schema.Struct({ held: Schema.Boolean })]);

const externalSchema = [sql`create schema g1_external`, sql`grant usage on schema g1_external to grants_runtime_a`];

const hiddenAccess: ReadonlyArray<{
  readonly name: string;
  readonly setup: ReadonlyArray<SQL>;
  readonly probe: (login: Redacted.Redacted) => Effect.Effect<unknown>;
  readonly apply: SQL;
  readonly granted: unknown;
  readonly findings: ReadonlyArray<string>;
  readonly held: SQL;
  readonly undo: ReadonlyArray<SQL>;
}> = [
  {
    name: "PUBLIC sequence USAGE",
    setup: [],
    probe: (login) => attempt(login, sql`select nextval('public.__alchemy_migrations_id_seq')`),
    apply: sql`grant usage on sequence public.__alchemy_migrations_id_seq to public`,
    granted: "ran",
    findings: [
      "PublicAccess:__alchemy_migrations_id_seq/USAGE",
      "EffectiveUnexpected:__alchemy_migrations_id_seq/USAGE",
    ],
    held: sql`select has_sequence_privilege('public', 'public.__alchemy_migrations_id_seq', 'USAGE') as held`,
    undo: [sql`revoke usage on sequence public.__alchemy_migrations_id_seq from public`],
  },
  {
    name: "runtime sequence USAGE",
    setup: [],
    probe: (login) => attempt(login, sql`select nextval('public.__alchemy_migrations_id_seq')`),
    apply: sql`grant usage on sequence public.__alchemy_migrations_id_seq to grants_runtime_a`,
    granted: "ran",
    findings: [
      "Unattributed:__alchemy_migrations_id_seq/USAGE",
      "EffectiveUnexpected:__alchemy_migrations_id_seq/USAGE",
    ],
    held: sql`select has_sequence_privilege('grants_runtime_a', 'public.__alchemy_migrations_id_seq', 'USAGE') as held`,
    undo: [sql`revoke usage on sequence public.__alchemy_migrations_id_seq from grants_runtime_a`],
  },
  {
    name: "a row in another schema",
    setup: [
      ...externalSchema,
      sql`create table g1_external.hidden (secret text)`,
      sql`insert into g1_external.hidden values ('sensitive')`,
    ],
    probe: (login) => readAs(login, sql`select secret from g1_external.hidden`),
    apply: sql`grant select on g1_external.hidden to grants_runtime_a`,
    granted: [{ secret: "sensitive" }],
    findings: ["OutsideScope:g1_external.hidden/SELECT"],
    held: sql`select has_table_privilege('grants_runtime_a', 'g1_external.hidden', 'SELECT') as held`,
    undo: [sql`drop schema g1_external cascade`],
  },
  {
    name: "an allowed table's name in another schema",
    setup: [
      ...externalSchema,
      sql`create table g1_external."user" (id text)`,
      sql`insert into g1_external."user" values ('shadow')`,
    ],
    probe: (login) => readAs(login, sql`select id from g1_external."user"`),
    apply: sql`grant select on g1_external."user" to grants_runtime_a`,
    granted: [{ id: "shadow" }],
    findings: ['OutsideScope:g1_external."user"/SELECT'],
    held: sql`select has_table_privilege('grants_runtime_a', 'g1_external."user"', 'SELECT') as held`,
    undo: [sql`drop schema g1_external cascade`],
  },
  {
    name: "a security-definer routine in another schema",
    setup: [
      ...externalSchema,
      sql`create function g1_external.g1_definer() returns int language sql security definer as 'select 1'`,
      sql`revoke execute on function g1_external.g1_definer() from public`,
    ],
    probe: (login) => readAs(login, sql`select g1_external.g1_definer() as one`),
    apply: sql`grant execute on function g1_external.g1_definer() to public`,
    granted: [{ one: 1 }],
    findings: ["SecurityDefiner:g1_external.g1_definer()"],
    held: sql`select has_function_privilege('public', 'g1_external.g1_definer()', 'EXECUTE') as held`,
    undo: [sql`drop schema g1_external cascade`],
  },
  {
    name: "CREATE on another schema",
    setup: externalSchema,
    probe: (login) => attempt(login, sql`create table g1_external.g1_made (id text)`),
    apply: sql`grant create on schema g1_external to grants_runtime_a`,
    granted: "ran",
    findings: ["OutsideScope:g1_external/CREATE"],
    held: sql`select has_schema_privilege('grants_runtime_a', 'g1_external', 'CREATE') as held`,
    undo: [sql`drop schema g1_external cascade`],
  },
];

test(
  "access the public table ACLs do not show fails the verifier, refuses a deploy and stays untouched",
  Effect.gen(function* () {
    const { admin, loginA } = yield* fixture;
    const before = yield* Ref.get(consumed);

    const outcomes = yield* Effect.forEach(
      hiddenAccess,
      ({ name, setup, probe, apply, held, undo }) =>
        Effect.gen(function* () {
          yield* Effect.forEach(setup, (statement) => asAdmin(admin, statement), { concurrency: 1 });

          const refused = yield* probe(loginA);
          const verifiedBefore = yield* verifyA(loginA);

          yield* asAdmin(admin, apply);

          const allowed = yield* probe(loginA);
          const verified = yield* verifyA(loginA);
          const deployed = yield* Effect.exit(deploy(stackOf(loginA, { ...full, schemaRevision: `hidden ${name}` })));
          const heldRows = yield* asAdmin(admin, held);
          const [kept] = yield* Schema.decodeUnknownEffect(Held)(heldRows);

          return { name, refused, verifiedBefore, allowed, verified, deployed: failureOf(deployed), kept: kept.held };
        }).pipe(
          Effect.ensuring(
            Effect.forEach(undo, (statement) => asAdmin(admin, statement), { concurrency: 1 }).pipe(Effect.orDie),
          ),
        ),
      { concurrency: 1 },
    );

    expect(outcomes).toEqual(
      Array.map(hiddenAccess, ({ name, granted, findings }) => ({
        name,
        refused: "42501",
        verifiedBefore: ["verified"],
        allowed: granted,
        verified: findings,
        deployed: `AuthRuntimeGrants.Conflict ${Array.join(findings, " ")}`,
        kept: true,
      })),
    );

    const consumersAfter = yield* Ref.get(consumed);
    expect(consumersAfter).toEqual(before);
    const verifiedAfter = yield* verifyA(loginA);
    expect(verifiedAfter).toEqual(["verified"]);
  }),
  { timeout: 240_000 },
);

test(
  "an observer that cannot read the role catalog fails rather than reporting absence",
  Effect.gen(function* () {
    const { admin, loginA } = yield* fixture;

    yield* asAdmin(admin, sql`revoke select on pg_catalog.pg_roles from public`);

    const blind = yield* Effect.exit(
      verifyGrants(
        { connectionUrl: loginA, principal: "grants_runtime_a" },
        authGrantPolicy,
        managedOf(authGrantPolicy),
      ),
    ).pipe(Effect.ensuring(asAdmin(admin, sql`grant select on pg_catalog.pg_roles to public`).pipe(Effect.orDie)));

    expect(failureOf(blind)).toBe("AuthRuntimeGrants.SqlFailed 42501");
    const verifiedAfter = yield* verifyA(loginA);
    expect(verifiedAfter).toEqual(["verified"]);
  }),
  { timeout: 120_000 },
);

test(
  "a foreign grant is a conflict: it stays untouched and the downstream consumer is not updated",
  Effect.gen(function* () {
    const { admin, loginA } = yield* fixture;
    const before = yield* Ref.get(consumed);

    yield* asAdmin(admin, sql`grant select on "__alchemy_migrations" to grants_runtime_a`);

    const foreignFindings = yield* verifyA(loginA);
    expect(foreignFindings).toEqual(["Unattributed:__alchemy_migrations/SELECT"]);

    const exit = yield* Effect.exit(deploy(stackOf(loginA, { ...full, schemaRevision: "r3" })));

    expect(failureOf(exit)).toBe("AuthRuntimeGrants.Conflict Unattributed:__alchemy_migrations/SELECT");
    const foreignRead = yield* attempt(loginA, sql`select 1 from "__alchemy_migrations" limit 0`);
    expect(foreignRead).toBe("ran");
    const consumersAfter = yield* Ref.get(consumed);
    expect(consumersAfter).toEqual(before);

    yield* asAdmin(admin, sql`revoke select on "__alchemy_migrations" from grants_runtime_a`);
    yield* deploy(stackOf(loginA, { ...full, schemaRevision: "r3" }));
  }),
  { timeout: 120_000 },
);

test(
  "a new unclassified relation fails before any grant changes",
  Effect.gen(function* () {
    const { admin, loginA } = yield* fixture;

    yield* asAdmin(admin, sql`create table public.g1_unclassified (id text)`);

    const exit = yield* Effect.exit(deploy(stackOf(loginA, { ...full, policy: withoutPrivileges(["user/DELETE"]) })));

    expect(failureOf(exit)).toBe("AuthRuntimeGrants.Conflict Unclassified:g1_unclassified");
    const deleteKept = yield* attempt(loginA, sql`delete from "user" where id = 'none'`);
    expect(deleteKept).toBe("ran");

    yield* asAdmin(admin, sql`drop table public.g1_unclassified`);
  }),
  { timeout: 120_000 },
);

test(
  "a failure after a revoke rolls the whole transaction back",
  Effect.gen(function* () {
    const { admin, loginA } = yield* fixture;
    const before = yield* Ref.get(consumed);

    // Holding an uncommitted change to verification's catalog row makes the provider's revoke on verification wait
    // past its lock_timeout, after its revoke on session already ran in the same transaction.
    const exit = yield* withSession(
      "blocker",
      admin,
      Effect.fnUntraced(function* (blocker) {
        yield* blocker.rows("begin", sql`begin`);
        yield* blocker.rows("hold", sql`grant select on "verification" to grants_runtime_b`);

        const deployed = yield* Effect.exit(
          deploy(stackOf(loginA, { ...full, policy: withoutPrivileges(["session/UPDATE", "verification/UPDATE"]) })),
        );

        yield* blocker.rows("release", sql`rollback`);

        return deployed;
      }),
    );

    expect(failureOf(exit)).toBe("AuthRuntimeGrants.SqlFailed 55P03");
    const sessionUpdate = yield* attempt(loginA, sql`update "session" set "userAgent" = 'x' where id = 'none'`);
    expect(sessionUpdate).toBe("ran");
    const verificationUpdate = yield* attempt(loginA, sql`update "verification" set value = 'x' where id = 'none'`);
    expect(verificationUpdate).toBe("ran");
    const consumersAfter = yield* Ref.get(consumed);
    expect(consumersAfter).toEqual(before);
  }),
  { timeout: 120_000 },
);

test(
  "a transaction whose connection dies keeps the body's failure and reports the failed rollback beside it",
  Effect.gen(function* () {
    const { loginA } = yield* fixture;

    const exit = yield* Effect.exit(
      withSession("runtime A", loginA, (session) =>
        session.transaction(session.rows("terminate", sql`select pg_terminate_backend(pg_backend_pid())`)),
      ),
    );

    const failures = Exit.isFailure(exit)
      ? Array.flatMap(exit.cause.reasons, (reason) =>
          Cause.isFailReason(reason)
            ? [`${reason.error.step}/${reason.error.phase}/${globalThis.String(reason.error.sqlstate)}`]
            : ["not a failure"],
        )
      : [];

    expect(failures).toEqual(["terminate/query/57P01", "rollback/query/null"]);
  }),
  { timeout: 60_000 },
);

test(
  "a lost state write after a committed revoke converges on the next deploy",
  Effect.gen(function* () {
    const { loginA } = yield* fixture;
    const reduced = withoutPrivileges(["account/DELETE"]);

    yield* Ref.set(failTerminalWrite, true);
    const lost = yield* Effect.exit(deploy(stackOf(loginA, { ...full, policy: reduced })));
    yield* Ref.set(failTerminalWrite, false);

    expect(failureOf(lost)).toBe("defect");
    const accountDelete = yield* attempt(loginA, sql`delete from "account" where id = 'none'`);
    expect(accountDelete).toBe("42501");

    const resumed = yield* deploy(stackOf(loginA, { ...full, policy: reduced }));

    expect(resumed.managed.length).toBe(15);
  }),
  { timeout: 120_000 },
);

test(
  "a lost state write after a committed grant is refused, and the owner releases exactly the reported grant",
  Effect.gen(function* () {
    const { admin, loginA } = yield* fixture;
    const before = yield* Ref.get(consumed);
    const reduced = withoutPrivileges(["account/DELETE"]);

    yield* Ref.set(failTerminalWrite, true);
    const lost = yield* Effect.exit(deploy(stackOf(loginA, full)));
    yield* Ref.set(failTerminalWrite, false);

    expect(failureOf(lost)).toBe("defect");
    const accountDeleteLost = yield* attempt(loginA, sql`delete from "account" where id = 'none'`);
    expect(accountDeleteLost).toBe("ran");

    const resumed = yield* Effect.exit(deploy(stackOf(loginA, full)));

    expect(failureOf(resumed)).toBe("AuthRuntimeGrants.Conflict Unattributed:account/DELETE");
    const consumersAfter = yield* Ref.get(consumed);
    expect(consumersAfter).toEqual(before);

    const release = (grants: ReadonlyArray<Grant>) =>
      releaseUnattributed({ target, roleId: "local-a", policy: full.policy, managed: managedOf(reduced), grants }).pipe(
        Effect.provideService(GrantAdminConnection, localAdmin(admin)),
        Effect.exit,
      );

    const refused = yield* release([
      { relation: "account", privilege: "DELETE" },
      { relation: "user", privilege: "SELECT" },
    ]);

    expect(failureOf(refused)).toBe("AuthRuntimeGrants.Conflict NotUnattributed:user/SELECT");
    const accountDeleteRefused = yield* attempt(loginA, sql`delete from "account" where id = 'none'`);
    expect(accountDeleteRefused).toBe("ran");

    const released = yield* release([{ relation: "account", privilege: "DELETE" }]);

    expect(Exit.isSuccess(released) ? released.value : "failed").toEqual([
      { relation: "account", privilege: "DELETE" },
    ]);
    const accountDeleteReleased = yield* attempt(loginA, sql`delete from "account" where id = 'none'`);
    expect(accountDeleteReleased).toBe("42501");
    const userSelectKept = yield* attempt(loginA, sql`select 1 from "user" limit 0`);
    expect(userSelectKept).toBe("ran");

    const recovered = yield* deploy(stackOf(loginA, full));

    expect(recovered.managed.length).toBe(16);
  }),
  { timeout: 120_000 },
);

test(
  "a lost state write after the first create's committed grants is refused as someone else's at the engine",
  Effect.gen(function* () {
    const { admin, loginC } = yield* fixture;
    const declared: Declared = { ...full, roleId: "local-c" };

    yield* Ref.set(failTerminalWrite, true);
    const lost = yield* Effect.exit(deploy(stackOf(loginC, declared, "PouroverGrantsLocalFirstCreate")));
    yield* Ref.set(failTerminalWrite, false);

    expect(failureOf(lost)).toBe("defect");
    const lostGrantRead = yield* attempt(loginC, sql`select 1 from "user" limit 0`);
    expect(lostGrantRead).toBe("ran");

    const resumed = yield* Effect.exit(deploy(stackOf(loginC, declared, "PouroverGrantsLocalFirstCreate")));

    expect(failureOf(resumed)).toBe("OwnedBySomeoneElse");
    const consumersAfter = yield* Ref.get(consumed);
    expect(consumersAfter).not.toContain("grants_runtime_c");

    const released = yield* releaseUnattributed({
      target,
      roleId: "local-c",
      policy: authGrantPolicy,
      managed: [],
      grants: managedOf(authGrantPolicy),
    }).pipe(Effect.provideService(GrantAdminConnection, localAdmin(admin)));

    expect(released.length).toBe(16);
    const releasedRead = yield* attempt(loginC, sql`select 1 from "user" limit 0`);
    expect(releasedRead).toBe("42501");

    const created = yield* deploy(stackOf(loginC, declared, "PouroverGrantsLocalFirstCreate"));

    expect(created.consumer).toBe("grants_runtime_c");

    yield* destroy(stackOf(loginC, declared, "PouroverGrantsLocalFirstCreate"));

    const destroyedRead = yield* attempt(loginC, sql`select 1 from "user" limit 0`);
    expect(destroyedRead).toBe("42501");
  }),
  { timeout: 180_000 },
);

test(
  "deleting grants for a runtime role that is already gone converges",
  Effect.gen(function* () {
    const { admin, loginD } = yield* fixture;
    const declared: Declared = { ...full, roleId: "local-d" };

    const created = yield* deploy(stackOf(loginD, declared, "PouroverGrantsLocalGone"));

    expect(created.managed.length).toBe(16);

    yield* asAdmin(admin, sql`drop owned by grants_runtime_d`);
    yield* asAdmin(admin, sql`drop role grants_runtime_d`);

    const destroyed = yield* Effect.exit(destroy(stackOf(loginD, declared, "PouroverGrantsLocalGone")));

    expect(failureOf(destroyed)).toBe("succeeded");
  }),
  { timeout: 120_000 },
);

// The planner re-plans a role whose branch reference changed (`alchemy` `Plan.ts:859-869`), which would re-run the
// grants on its own; here the role does not reference the branch, so only the migration hashes can.
const composedStack = (migrations: string) =>
  Alchemy.Stack(
    "PouroverGrantsLocalComposed",
    { providers, state: FaultyState },
    Effect.gen(function* () {
      const branch = yield* Planetscale.PostgresBranch("DatabaseBranch", {
        database: "local",
        parentBranch: "main",
        migrations,
      });

      const role = yield* Planetscale.PostgresRole("AuthRuntime", {
        database: "local",
        branch: "main",
        inheritedRoles: [],
      });

      const grants = yield* authRuntimeGrantsFor(role, branch);
      const consumer = yield* Consumer("Consumer", { user: grants.origin.user });

      return { managed: grants.managed, consumer: consumer.user };
    }),
  );

test(
  "the composed grants wait for migrations: a failed run withholds them, and a new revision verifies again",
  Effect.gen(function* () {
    const { admin, loginE } = yield* fixture;

    yield* Ref.set(localLogin, { id: "local-e", principal: "grants_runtime_e", login: loginE });

    const first = yield* deploy(composedStack("migrations-1"));

    expect({ managed: first.managed.length, consumer: first.consumer }).toEqual({
      managed: 16,
      consumer: "grants_runtime_e",
    });

    yield* asAdmin(admin, sql`revoke delete on "session" from grants_runtime_e`);
    yield* Ref.set(migrationFails, true);

    const before = yield* Ref.get(consumed);
    const failed = yield* Effect.exit(deploy(composedStack("migrations-2")));

    yield* Ref.set(migrationFails, false);

    expect(failureOf(failed)).toBe("GrantsLocal.MigrationFailed");
    const deleteWithheld = yield* attempt(loginE, sql`delete from "session" where id = 'none'`);
    expect(deleteWithheld).toBe("42501");
    const consumersAfter = yield* Ref.get(consumed);
    expect(consumersAfter).toEqual(before);

    yield* deploy(composedStack("migrations-2"));

    const deleteRepaired = yield* attempt(loginE, sql`delete from "session" where id = 'none'`);
    expect(deleteRepaired).toBe("ran");

    yield* destroy(composedStack("migrations-2"));

    const destroyedRead = yield* attempt(loginE, sql`select 1 from "user" limit 0`);
    expect(destroyedRead).toBe("42501");
  }),
  { timeout: 180_000 },
);

test(
  "a new role ID replaces the resource: B is granted, then A's recorded grants are revoked",
  Effect.gen(function* () {
    const { loginA, loginB } = yield* fixture;

    const replaced = yield* deploy(stackOf(loginB, { ...full, roleId: "local-b" }));

    expect(replaced.consumer).toBe("grants_runtime_b");
    const readB = yield* attempt(loginB, sql`select 1 from "user" limit 0`);
    expect(readB).toBe("ran");
    const readA = yield* attempt(loginA, sql`select 1 from "user" limit 0`);
    expect(readA).toBe("42501");
  }),
  { timeout: 120_000 },
);

const registersGrants = <ROut, E, R>(layer: Layer.Layer<ROut, E, R>) =>
  Layer.build(layer).pipe(
    Effect.flatMap((context) =>
      Provider.tryFindProviderRegistrationByType<AuthRuntimeGrants>("Pourover.AuthRuntimeGrants").pipe(
        Effect.provideContext(context),
      ),
    ),
    Effect.map(Option.isSome),
    Effect.scoped,
  );

const declaringStack = Layer.mergeAll(
  Layer.succeed(Alchemy.Stack, {
    name: "PouroverGrantsLocalProviders",
    stage: "grantslocal",
    resources: {},
    bindings: {},
    actions: {},
  }),
  Layer.succeed(Alchemy.Stage, "grantslocal"),
);

test(
  "the stack's providers register the grants provider, and the platform providers fixtures build on do not",
  Effect.gen(function* () {
    const stack = yield* registersGrants(stackProviders.pipe(Layer.provide(declaringStack)));
    const platform = yield* registersGrants(platformProviders.pipe(Layer.provide(declaringStack)));

    expect({ stack, platform }).toEqual({ stack: true, platform: false });
  }),
  { timeout: 60_000 },
);

type Migrated = "database" | "branch";

const servingStackName = (migrated: Migrated) =>
  migrated === "database" ? "PouroverGrantsLocalServingMain" : "PouroverGrantsLocalServingBranch";

const servingStack = (migrated: Migrated, migrations: string) =>
  Alchemy.Stack(
    servingStackName(migrated),
    { providers, state: FaultyState },
    Effect.gen(function* () {
      const database = yield* Planetscale.PostgresDatabase("Database", {
        clusterSize: "PS_5",
        migrations: migrated === "database" ? migrations : "database migrations",
      });

      const branchOf =
        migrated === "database"
          ? Effect.succeed("main" as const)
          : Planetscale.PostgresBranch("DatabaseBranch", { database, parentBranch: "main", migrations });

      const branch = yield* branchOf;
      const { hyperdrive } = yield* AuthHyperdrive(database, branch);

      return { hyperdriveId: hyperdrive.hyperdriveId };
    }),
  );

const rowOf = (migrated: Migrated, logicalId: string) =>
  Array.findFirst(
    Record.toEntries(stateRecord[servingStackName(migrated)]?.["grantslocal"] ?? {}),
    ([fqn]) => fqn === logicalId || String.endsWith(`/${logicalId}`)(fqn),
  ).pipe(
    Option.map(([, row]) => row),
    Option.getOrUndefined,
  );

// A resource planned for creation is stored as `creating`, without attributes, before it waits on its inputs
// (`alchemy/src/Apply.ts:799-816`, `:850`, `:937`).
const reconciled = (migrated: Migrated, logicalId: string) => rowOf(migrated, logicalId)?.attr !== undefined;

const PersistedConnection = Schema.Struct({
  status: Schema.String,
  props: Schema.Struct({ caching: Schema.Struct({ disabled: Schema.Boolean }) }),
  attr: Schema.Struct({
    origin: Schema.Struct({ user: Schema.String }),
    dev: Schema.Struct({ user: Schema.String }),
  }),
});

const connectionOf = (migrated: Migrated) =>
  Option.getOrElse(
    Option.map(Schema.decodeUnknownOption(PersistedConnection)(rowOf(migrated, "AuthHyperdrive")), (row) => ({
      origin: row.attr.origin.user,
      dev: row.attr.dev.user,
      cachingDisabled: row.props.caching.disabled,
    })),
    () => "absent" as const,
  );

const InheritedRoles = Schema.Struct({ props: Schema.Struct({ inheritedRoles: Schema.Array(Schema.String) }) });

const servedBy = (user: string) => ({ origin: user, dev: user, cachingDisabled: true });

test(
  "AuthHyperdrive on main: the connection takes the restricted login only after its grants verified",
  Effect.gen(function* () {
    const { admin, loginF, loginG, loginI } = yield* fixture;

    yield* Ref.set(localLogin, { id: "local-f", principal: "grants_runtime_f", login: loginF });
    yield* Ref.set(migrationFails, true);

    const unmigrated = yield* Effect.exit(deploy(servingStack("database", "m1")));

    yield* Ref.set(migrationFails, false);

    expect(failureOf(unmigrated)).toBe("GrantsLocal.MigrationFailed");
    expect(
      Array.map(["AuthRuntimeRestricted", "AuthRuntimeGrants", "AuthHyperdrive"], (id) => reconciled("database", id)),
    ).toEqual([false, false, false]);

    yield* deploy(servingStack("database", "m1"));

    expect(connectionOf("database")).toEqual(servedBy("grants_runtime_f"));
    const roleProps = Schema.decodeUnknownOption(InheritedRoles)(rowOf("database", "AuthRuntimeRestricted"));
    expect(Option.map(roleProps, ({ props }) => props.inheritedRoles)).toEqual(Option.some([]));
    const servedRead = yield* attempt(loginF, sql`select 1 from "user" limit 0`);
    expect(servedRead).toBe("ran");
    const historyRead = yield* attempt(loginF, sql`select * from "__alchemy_migrations"`);
    expect(historyRead).toBe("42501");

    const reached = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const hold = { reached, release };

    yield* Ref.set(adminHold, Option.some(hold));
    yield* Ref.set(localLogin, { id: "local-g", principal: "grants_runtime_g", login: loginG });

    const deploying = yield* Effect.forkChild(deploy(servingStack("database", "m1")));

    const whileHeld = yield* Deferred.await(hold.reached).pipe(
      Effect.timeout("30 seconds"),
      Effect.map(() => connectionOf("database")),
      Effect.ensuring(
        Ref.set(adminHold, Option.none()).pipe(Effect.andThen(Deferred.succeed(hold.release, undefined))),
      ),
    );

    yield* Fiber.join(deploying);

    expect(whileHeld).toEqual(servedBy("grants_runtime_f"));
    expect(connectionOf("database")).toEqual(servedBy("grants_runtime_g"));
    const movedRead = yield* attempt(loginG, sql`select 1 from "user" limit 0`);
    expect(movedRead).toBe("ran");
    const retiredRead = yield* attempt(loginF, sql`select 1 from "user" limit 0`);
    expect(retiredRead).toBe("42501");

    yield* asAdmin(admin, sql`grant g1_group to grants_runtime_i`);
    yield* Ref.set(localLogin, { id: "local-i", principal: "grants_runtime_i", login: loginI });

    const refused = yield* Effect.exit(deploy(servingStack("database", "m1")));

    expect(failureOf(refused)).toBe("AuthRuntimeGrants.Conflict Membership:g1_group");
    expect(connectionOf("database")).toEqual(servedBy("grants_runtime_g"));

    yield* asAdmin(admin, sql`revoke g1_group from grants_runtime_i`);
    yield* Ref.set(adminCleanupFails, true);

    const unconfirmed = yield* Effect.exit(deploy(servingStack("database", "m1")));

    yield* Ref.set(adminCleanupFails, false);

    expect(failureOf(unconfirmed)).toBe("AuthRuntimeGrants.CleanupFailed");
    expect(connectionOf("database")).toEqual(servedBy("grants_runtime_g"));

    yield* releaseUnattributed({
      target,
      roleId: "local-i",
      policy: authGrantPolicy,
      managed: [],
      grants: managedOf(authGrantPolicy),
    }).pipe(Effect.provideService(GrantAdminConnection, localAdmin(admin)));

    yield* deploy(servingStack("database", "m1"));

    expect(connectionOf("database")).toEqual(servedBy("grants_runtime_i"));
    const recoveredRead = yield* attempt(loginI, sql`select 1 from "user" limit 0`);
    expect(recoveredRead).toBe("ran");

    yield* destroy(servingStack("database", "m1"));

    expect(connectionOf("database")).toBe("absent");
    const destroyedRead = yield* attempt(loginI, sql`select 1 from "user" limit 0`);
    expect(destroyedRead).toBe("42501");
  }),
  { timeout: 180_000 },
);

test(
  "AuthHyperdrive on a branch: the grants verify again when the branch's migrations change",
  Effect.gen(function* () {
    const { admin, loginH } = yield* fixture;

    yield* Ref.set(localLogin, { id: "local-h", principal: "grants_runtime_h", login: loginH });

    yield* deploy(servingStack("branch", "b1"));

    expect(connectionOf("branch")).toEqual(servedBy("grants_runtime_h"));

    yield* asAdmin(admin, sql`revoke delete on "session" from grants_runtime_h`);
    yield* Ref.set(migrationFails, true);

    const failed = yield* Effect.exit(deploy(servingStack("branch", "b2")));

    yield* Ref.set(migrationFails, false);

    expect(failureOf(failed)).toBe("GrantsLocal.MigrationFailed");
    const deleteWithheld = yield* attempt(loginH, sql`delete from "session" where id = 'none'`);
    expect(deleteWithheld).toBe("42501");

    yield* deploy(servingStack("branch", "b2"));

    const deleteRepaired = yield* attempt(loginH, sql`delete from "session" where id = 'none'`);
    expect(deleteRepaired).toBe("ran");
    expect(connectionOf("branch")).toEqual(servedBy("grants_runtime_h"));

    yield* destroy(servingStack("branch", "b2"));

    expect(connectionOf("branch")).toBe("absent");
    const destroyedRead = yield* attempt(loginH, sql`select 1 from "user" limit 0`);
    expect(destroyedRead).toBe("42501");
  }),
  { timeout: 180_000 },
);

afterAll(
  Effect.gen(function* () {
    const { loginB } = yield* fixture;

    yield* destroy(stackOf(loginB, { ...full, roleId: "local-b" }));

    const destroyedRead = yield* attempt(loginB, sql`select 1 from "user" limit 0`);
    expect(destroyedRead).toBe("42501");
  }),
  { timeout: 120_000 },
);
