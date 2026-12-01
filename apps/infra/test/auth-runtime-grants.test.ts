import { State } from "alchemy/State";
import { type SQL, sql } from "drizzle-orm";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import * as PlanetscaleApi from "@distilled.cloud/planetscale";
import { Credentials } from "@distilled.cloud/planetscale/Credentials";
import { expect } from "@effect/vitest";

import { type AuthGrantPolicy, type Grant, authGrantPolicy } from "@pourover/backend/auth/AuthGrantPolicy";
import { releaseUnattributed, verifyGrants } from "@pourover/backend/auth/AuthRuntimeGrants";
import { type BranchTarget, GrantAdminConnection } from "@pourover/backend/auth/GrantAdminConnection";
import { observe as observeGrants } from "@pourover/backend/auth/GrantCatalog";
import { type GrantSession, withSession } from "@pourover/backend/auth/GrantSql";

import { type LedgerEntry, awaitApiAbsence, awaitDatabaseAbsence, pollUntil } from "./auth-grants-probe/Roles.ts";
import {
  PlanetscaleApiLive,
  adminsSeen,
  consumerApplied,
  databasePrefix,
  fixtureAdmin,
  fixtureProviders,
  grantedStack,
  liveRoles,
  stackName,
  stage,
  tightPolicy,
  tlsOf,
  ungrantedStack,
  witnessFailures,
} from "./auth-runtime-grants/Fixture.ts";
import { failureOf, grantsOwnership, note } from "./auth-runtime-grants/Ownership.ts";
import { fixtureDatabases as listFixtureDatabases } from "./fixtureDatabases.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: fixtureProviders,
  state: Cloudflare.state(),
  stage,
});

const hookTimeout = { timeout: 1_800_000 };

const gateTimeout = { timeout: 900_000 };

const withPlanetscaleApi = Effect.provide(PlanetscaleApiLive);

const withAdministrator = Effect.provide(fixtureAdmin);

const initialStack = grantedStack("AuthRuntime", "full");

const deployInitial = deploy(initialStack);

type Deployed = Effect.Success<typeof deployInitial>;

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const ledger = Ref.makeUnsafe<ReadonlyArray<LedgerEntry>>([]);

const gatesPassed = Ref.makeUnsafe(0);

const current = Ref.makeUnsafe(Option.none<Deployed>());

const postgresMembers = Ref.makeUnsafe(Option.none<ReadonlyArray<string>>());

const fixtureDatabases = (organization: string) => listFixtureDatabases(organization, databasePrefix);

const requireGate = (gate: number) =>
  Ref.get(gatesPassed).pipe(
    Effect.flatMap((passed) =>
      passed >= gate ? Effect.void : Effect.die(`Gate ${gate} has not passed; this dependent gate does not run.`),
    ),
  );

const passGate = (gate: number) => Ref.set(gatesPassed, gate);

const latest = Ref.get(current).pipe(
  Effect.flatMap((deployed) =>
    Option.match(deployed, {
      onNone: () => Effect.die("No deploy has succeeded; this gate does not run."),
      onSome: Effect.succeed,
    }),
  ),
);

const targetOf = (deployed: { readonly target: BranchTarget }): BranchTarget => ({
  organization: deployed.target.organization,
  database: deployed.target.database,
  branch: deployed.target.branch,
});

const stageResources = Effect.gen(function* () {
  const makeStore = yield* State;
  const store = yield* makeStore;
  const listed = yield* store.list({ stack: stackName, stage });
  const replaced = yield* store.getReplacedResources({ stack: stackName, stage });

  return [...listed, ...Array.map(replaced, ({ fqn }) => fqn)];
});

const ownership = grantsOwnership(
  {
    stageResources,
    organization: Credentials.pipe(
      Effect.flatten,
      Effect.map(({ organization }) => organization),
      withPlanetscaleApi,
    ),
    fixtureDatabases: (organization) => fixtureDatabases(organization).pipe(withPlanetscaleApi),
    deploy: deployInitial,
    destroy: destroy(initialStack),
    cleanupAdmin: (branch, entry) =>
      PlanetscaleApi.deleteRole({ ...branch, id: entry.id, successor: "postgres" }).pipe(
        Effect.catchTag("NotFound", () => Effect.void),
        Effect.andThen(awaitApiAbsence(branch, entry.id)),
        withPlanetscaleApi,
      ),
    awaitDatabaseAbsence: (branch) =>
      awaitDatabaseAbsence(branch.organization, branch.database).pipe(withPlanetscaleApi),
  },
  ledger,
);

const fixture = beforeAll(
  Effect.gen(function* () {
    const deployed = yield* ownership.start;

    yield* Ref.set(current, Option.some(deployed));
    yield* encodeJson({ target: deployed.target, loginId: deployed.login.id }).pipe(
      Effect.orDie,
      Effect.flatMap((details) => note("initial deploy target", details)),
    );

    return deployed;
  }),
  hookTimeout,
);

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

const verifyAs = (deployed: Deployed, policy: AuthGrantPolicy) =>
  verifyGrants({ connectionUrl: deployed.login.connectionUrl, principal: deployed.principal }, policy, [
    ...deployed.managed,
  ]).pipe(
    Effect.as(["verified"]),
    Effect.catchTag("AuthRuntimeGrants.VerificationFailed", (failure) => Effect.succeed(failure.findings)),
  );

const crudLabels = (policy: AuthGrantPolicy) =>
  Array.flatMap(policy.allowed, ({ relation, privileges }) =>
    Array.map(privileges, (privilege) => `${relation}/${privilege}`),
  ).sort();

const fullLabels = [
  "account/DELETE",
  "account/INSERT",
  "account/SELECT",
  "account/UPDATE",
  "session/DELETE",
  "session/INSERT",
  "session/SELECT",
  "session/UPDATE",
  "user/DELETE",
  "user/INSERT",
  "user/SELECT",
  "user/UPDATE",
  "verification/DELETE",
  "verification/INSERT",
  "verification/SELECT",
  "verification/UPDATE",
];

const MemberRows = Schema.Array(Schema.Struct({ name: Schema.String }));

const postgresMembersAs = (login: Redacted.Redacted) =>
  withSession("postgres members", login, (session) =>
    session.rows(
      "postgres members",
      sql`select r.rolname::text as name from pg_auth_members m
        join pg_roles r on r.oid = m.member join pg_roles p on p.oid = m.roleid
        where p.rolname = 'postgres' order by 1`,
    ),
  ).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(MemberRows)),
    Effect.map((rows) => Array.map(rows, ({ name }) => name)),
  );

const inspectRoles = Effect.fnUntraced(function* (
  step: string,
  deployed: { readonly target: BranchTarget; readonly login: { readonly connectionUrl: Redacted.Redacted } },
) {
  const target = targetOf(deployed);
  const live = yield* liveRoles(target).pipe(withPlanetscaleApi);

  const temporary = Array.filter(
    live,
    (role) => !role.default && (role.ttl !== null || role.inherited_roles.includes("postgres")),
  );

  for (const role of temporary) {
    yield* Ref.update(ledger, (entries) => [
      ...Array.filter(entries, ({ id }) => id !== role.id),
      { label: `live after ${step}`, id: role.id, expiresAt: role.expires_at, status: "created" as const },
    ]);
  }

  const witnessed = yield* Ref.get(adminsSeen);
  const liveIds = new Set(Array.map(live, ({ id }) => id));

  const stillListed = Function.pipe(
    witnessed,
    Array.filter(({ id }) => liveIds.has(id)),
    Array.map(({ id }) => id),
  );

  const admins = new Set(Array.map(witnessed, ({ baseUsername }) => baseUsername));
  const baselineMembers = yield* Ref.get(postgresMembers);

  const members = yield* pollUntil(
    "catalog postgres members",
    step,
    "120 seconds",
    postgresMembersAs(deployed.login.connectionUrl),
    (names) => (Array.some(names, (name) => admins.has(name)) ? Option.none() : Option.some(names)),
    (names) => `${names.length} members`,
  );

  if (Option.isNone(baselineMembers)) {
    yield* Ref.set(postgresMembers, Option.some(members));
  }

  const failures = yield* Ref.get(witnessFailures);

  yield* encodeJson({
    liveRoles: Array.map(live, ({ id, name, ttl, inherited_roles, default: isDefault }) => ({
      id,
      name,
      ttl,
      inheritedRoles: inherited_roles,
      default: isDefault,
    })),
    temporary: Array.map(temporary, ({ id }) => id),
    adminsWitnessed: Array.map(witnessed, ({ id, baseUsername }) => ({ id, baseUsername })),
    stillListed,
    postgresMembers: members,
    witnessFailures: failures,
  }).pipe(
    Effect.orDie,
    Effect.flatMap((details) => note(`roles after ${step}`, details)),
  );

  expect(
    Array.map(temporary, ({ id }) => id),
    `no temporary role may outlive ${step}`,
  ).toEqual([]);
  expect(stillListed, `no witnessed administrator may stay listed after ${step}`).toEqual([]);
  expect(members, `the catalog's postgres members after ${step}`).toEqual(
    Option.getOrElse(baselineMembers, () => members),
  );
  expect(failures, "every administrator was witnessed").toEqual([]);
});

// The same login without TLS: "accepted", or how the platform refused it. The backend's `pg_stat_ssl` does not show
// the client's TLS on PlanetScale, which reports `false` for a verify-full session (measured in the second cloud
// run), so a refused plaintext login is what shows that every accepted session used TLS.
const plaintextLogin = (login: Redacted.Redacted) => {
  const url = new URL(Redacted.value(login));

  url.searchParams.set("sslmode", "disable");

  return withSession("plaintext login", Redacted.make(url.toString()), (session) =>
    session.rows("plaintext", sql`select 1`),
  ).pipe(
    Effect.as("accepted"),
    Effect.catch((error) => Effect.succeed(`${error.phase} ${error.sqlstate ?? error.errorClass}`)),
  );
};

const Identity = Schema.Tuple([Schema.Struct({ current_user: Schema.String, session_user: Schema.String })]);

const NamespaceRows = Schema.Array(
  Schema.Struct({
    name: Schema.String,
    owner: Schema.String,
    system: Schema.Boolean,
    loginUsage: Schema.Boolean,
    loginCreate: Schema.Boolean,
    publicUsage: Schema.Boolean,
    publicCreate: Schema.Boolean,
    relations: Schema.Int,
    routines: Schema.Int,
    definers: Schema.Int,
  }),
);

const namespacesAs = (session: GrantSession, principal: string) =>
  session
    .rows(
      "namespace inventory",
      sql`select n.nspname::text as name, pg_get_userbyid(n.nspowner)::text as owner,
          (n.nspname = 'information_schema' or n.nspname ~ '^pg_') as system,
          has_schema_privilege(${principal}, n.oid, 'USAGE') as "loginUsage",
          has_schema_privilege(${principal}, n.oid, 'CREATE') as "loginCreate",
          has_schema_privilege('public', n.oid, 'USAGE') as "publicUsage",
          has_schema_privilege('public', n.oid, 'CREATE') as "publicCreate",
          (select count(*) from pg_class c where c.relnamespace = n.oid)::int as relations,
          (select count(*) from pg_proc p where p.pronamespace = n.oid)::int as routines,
          (select count(*) from pg_proc p where p.pronamespace = n.oid and p.prosecdef)::int as definers
        from pg_namespace n order by 1`,
    )
    .pipe(Effect.flatMap(Schema.decodeUnknownEffect(NamespaceRows)));

test(
  "gate 1: the consumer receives the login's origin only after its 16 grants verify on the real platform",
  Effect.gen(function* () {
    const deployed = yield* fixture;
    const verified = yield* verifyAs(deployed, authGrantPolicy);
    const applied = yield* Ref.get(consumerApplied);
    const witnessed = yield* Ref.get(adminsSeen);

    const apiRole = yield* PlanetscaleApi.getRole({ ...targetOf(deployed), id: deployed.login.id }).pipe(
      withPlanetscaleApi,
    );

    const seen = yield* withSession("login identity", deployed.login.connectionUrl, (session) =>
      Effect.all(
        {
          identity: session
            .rows("identity", sql`select current_user::text as current_user, session_user::text as session_user`)
            .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Identity))),
          ssl: tlsOf(session),
          roleCount: session.rows("role count", sql`select count(*)::int as roles from pg_roles`),
          observation: observeGrants(session, deployed.principal),
          namespaces: namespacesAs(session, deployed.principal),
        },
        { concurrency: 1 },
      ),
    );

    const [loginIdentity] = seen.identity;
    const authid = yield* attempt(deployed.login.connectionUrl, sql`select 1 from pg_authid limit 1`);
    const sslmode = new URL(Redacted.value(deployed.login.connectionUrl)).searchParams.get("sslmode");
    const plaintext = yield* plaintextLogin(deployed.login.connectionUrl);
    const authTables = new Set(["user", "session", "account", "verification"]);

    const owners = [
      ...new Set(
        Function.pipe(
          seen.observation.inventory,
          Array.filter(({ relation }) => authTables.has(relation)),
          Array.map(({ owner }) => owner),
        ),
      ),
    ];

    const grantRows = seen.observation.grants;

    const effective = Array.map(
      seen.observation.effective,
      ({ relation, privilege }) => `${relation}/${privilege}`,
    ).sort();

    yield* encodeJson({
      loginId: deployed.login.id,
      loginUsername: deployed.login.username,
      apiUsername: apiRole.username,
      consumer: deployed.consumer,
      consumerApplied: applied,
      managed: deployed.managed.length,
      verified,
      principal: deployed.principal,
      apiBaseUsername: apiRole.base_username,
      apiInheritedRoles: apiRole.inherited_roles,
      currentUser: loginIdentity.current_user,
      sessionUser: loginIdentity.session_user,
      sslmode,
      backendSsl: seen.ssl,
      plaintext,
      serverVersion: deployed.serverVersion,
      publicBaseline: deployed.publicBaseline,
      pgRolesVisible: seen.roleCount,
      pgAuthid: authid,
      inventory: seen.observation.inventory,
      owners,
      grantRows: grantRows.length,
      grantable: Array.filter(grantRows, ({ grantable }) => grantable).length,
      grantors: [...new Set(Array.map(grantRows, ({ grantor }) => grantor))],
      effective,
      publicEffective: seen.observation.publicEffective,
      memberships: seen.observation.memberships,
      definers: seen.observation.definers,
      outside: seen.observation.outside,
      namespaces: seen.namespaces,
      principalAttributes: seen.observation.principal,
      admins: witnessed,
    }).pipe(
      Effect.orDie,
      Effect.flatMap((details) => note("gate 1 platform facts", details)),
    );

    expect(deployed.consumer).toBe(deployed.login.username);
    expect(String.startsWith(`${deployed.principal}.`)(deployed.login.username)).toBe(true);
    expect(applied).toEqual([`${deployed.login.username}/full`]);
    expect(Array.map([...deployed.managed], ({ relation, privilege }) => `${relation}/${privilege}`).sort()).toEqual(
      fullLabels,
    );
    expect(verified).toEqual(["verified"]);
    expect(apiRole.base_username).toBe(deployed.principal);
    expect(apiRole.username).toBe(deployed.login.username);
    expect(loginIdentity).toEqual({ current_user: deployed.principal, session_user: deployed.principal });
    expect(apiRole.inherited_roles).toEqual([]);
    expect(sslmode).not.toBe("disable");
    expect(plaintext).not.toBe("accepted");
    expect(authid).toBe("42501");
    expect(seen.observation.principal.visible).toBe(true);
    expect(owners.length).toBe(1);
    expect(grantRows.length).toBe(16);
    expect(Array.every(grantRows, ({ grantable, grantor }) => !grantable && grantor === owners[0])).toBe(true);
    expect(effective).toEqual(fullLabels);
    expect(seen.observation.publicEffective).toEqual([]);
    expect(seen.observation.memberships).toEqual([]);
    expect(seen.observation.definers).toEqual([]);
    expect(seen.observation.outside).toEqual([]);
    expect(
      Function.pipe(
        seen.namespaces,
        Array.filter(({ name }) => name === "public"),
        Array.map(({ loginUsage }) => loginUsage),
      ),
    ).toEqual([true]);
    expect(witnessed.length).toBeGreaterThan(0);

    for (const admin of witnessed) {
      expect(admin.ttl).toBe(600);
      expect(admin.inheritedRoles).toEqual(["postgres"]);
      expect(admin.currentUser).toBe(admin.baseUsername);
      expect(admin.sessionUser).toBe(admin.baseUsername);
    }

    yield* inspectRoles("initial deploy", deployed);
    yield* passGate(1);
  }),
  gateTimeout,
);

const syntheticIds = {
  user: "g1c-user",
  session: "g1c-session",
  account: "g1c-account",
  verification: "g1c-verification",
};

const CrudRead = Schema.Array(
  Schema.Struct({ name: Schema.String, token: Schema.String, account: Schema.String, value: Schema.String }),
);

const Count = Schema.Tuple([Schema.Struct({ rows: Schema.Int })]);

const fixtureRows = (session: GrantSession) =>
  session
    .rows(
      "fixture rows",
      sql`select (select count(*) from "user" where id = ${syntheticIds.user})::int
      + (select count(*) from "session" where id = ${syntheticIds.session})::int
      + (select count(*) from "account" where id = ${syntheticIds.account})::int
      + (select count(*) from "verification" where id = ${syntheticIds.verification})::int as rows`,
    )
    .pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Count)),
      Effect.map(([row]) => row.rows),
    );

test(
  "gate 2: the runtime login inserts, reads, updates and deletes synthetic rows on all four auth tables, and nothing else",
  Effect.gen(function* () {
    yield* requireGate(1);

    const deployed = yield* latest;
    const login = deployed.login.connectionUrl;

    const crud = yield* withSession("synthetic crud", login, (session) =>
      session.transaction(
        Effect.gen(function* () {
          yield* session.rows(
            "insert user",
            sql`insert into "user" (id, name, email) values (${syntheticIds.user}, 'Synthetic', 'grants-g1-cloud@example.invalid')`,
          );
          yield* session.rows(
            "insert session",
            sql`insert into "session" (id, "expiresAt", token, "userId")
              values (${syntheticIds.session}, now() + interval '1 hour', 'g1c-t1', ${syntheticIds.user})`,
          );
          yield* session.rows(
            "insert account",
            sql`insert into "account" (id, "accountId", "providerId", "userId")
              values (${syntheticIds.account}, 'g1c-acc', 'credential', ${syntheticIds.user})`,
          );
          yield* session.rows(
            "insert verification",
            sql`insert into "verification" (id, identifier, value, "expiresAt")
              values (${syntheticIds.verification}, 'g1c', 'g1c-v1', now() + interval '1 hour')`,
          );
          yield* session.rows("update user", sql`update "user" set name = 'Changed' where id = ${syntheticIds.user}`);
          yield* session.rows(
            "update session",
            sql`update "session" set token = 'g1c-t2' where id = ${syntheticIds.session}`,
          );
          yield* session.rows(
            "update account",
            sql`update "account" set "accountId" = 'g1c-acc2' where id = ${syntheticIds.account}`,
          );
          yield* session.rows(
            "update verification",
            sql`update "verification" set value = 'g1c-v2' where id = ${syntheticIds.verification}`,
          );

          const rows = yield* session.rows(
            "read back",
            sql`select u.name, s.token, a."accountId" as account, v.value from "user" u
              join "session" s on s."userId" = u.id join "account" a on a."userId" = u.id
              cross join "verification" v where u.id = ${syntheticIds.user} and v.id = ${syntheticIds.verification}`,
          );

          const read = yield* Schema.decodeUnknownEffect(CrudRead)(rows);

          yield* session.rows(
            "delete verification",
            sql`delete from "verification" where id = ${syntheticIds.verification}`,
          );
          yield* session.rows("delete account", sql`delete from "account" where id = ${syntheticIds.account}`);
          yield* session.rows("delete session", sql`delete from "session" where id = ${syntheticIds.session}`);
          yield* session.rows("delete user", sql`delete from "user" where id = ${syntheticIds.user}`);

          const left = yield* fixtureRows(session);

          return { read, left };
        }),
      ),
    );

    const afterCommit = yield* withSession("synthetic rows after commit", login, fixtureRows);

    const foreignKey = yield* attempt(
      login,
      sql`insert into "session" (id, "expiresAt", token, "userId") values ('g1c-orphan', now(), 'g1c-t3', 'g1c-missing')`,
    );

    const notNull = yield* attempt(login, sql`insert into "user" (id, name) values ('g1c-no-email', 'Synthetic')`);

    const statusCheck = yield* attempt(
      login,
      sql`insert into "user" (id, name, email, status) values ('g1c-status', 'Synthetic', 'grants-g1-status@example.invalid', 'superadmin')`,
    );

    const migrations = yield* attempt(login, sql`select * from "__alchemy_migrations"`);
    const migrationsSequence = yield* attempt(login, sql`select nextval('__alchemy_migrations_id_seq')`);
    const truncate = yield* attempt(login, sql`truncate "verification"`);
    const alter = yield* attempt(login, sql`alter table "user" add column g1 text`);
    const drop = yield* attempt(login, sql`drop table "verification"`);
    const create = yield* attempt(login, sql`create table public.g1_created (id text)`);
    const temporary = yield* attempt(login, sql`create temporary table g1_temporary (id text)`);

    const refusals = {
      foreignKey,
      notNull,
      statusCheck,
      migrations,
      migrationsSequence,
      truncate,
      alter,
      drop,
      create,
      temporary,
    };

    yield* encodeJson({ crud, afterCommit, refusals, publicBaseline: deployed.publicBaseline }).pipe(
      Effect.orDie,
      Effect.flatMap((details) => note("gate 2 crud and refusals", details)),
    );

    expect(crud).toEqual({
      read: [{ name: "Changed", token: "g1c-t2", account: "g1c-acc2", value: "g1c-v2" }],
      left: 0,
    });
    expect(afterCommit).toBe(0);
    expect(refusals).toEqual({
      foreignKey: "23503",
      notNull: "23502",
      statusCheck: "23514",
      migrations: "42501",
      migrationsSequence: "42501",
      truncate: "42501",
      alter: "42501",
      drop: "42501",
      create: "42501",
      temporary: deployed.publicBaseline.temporary ? "ran" : "42501",
    });

    yield* passGate(2);
  }),
  gateTimeout,
);

const SetRole = Schema.Tuple([Schema.Struct({ current_user: Schema.String })]);

test(
  "gate 3: the production administrator is a 600-second postgres member that can SET LOCAL ROLE postgres, and is gone after use",
  Effect.gen(function* () {
    yield* requireGate(2);

    const deployed = yield* latest;
    const before = yield* Ref.get(adminsSeen);

    const acting = yield* GrantAdminConnection.pipe(
      Effect.flatMap((admin) =>
        admin.withAdmin({
          target: targetOf(deployed),
          use: (session) =>
            session.transaction(
              Effect.gen(function* () {
                yield* session.rows("set local role postgres", sql`set local role postgres`);

                const rows = yield* session.rows("acting", sql`select current_user::text as current_user`);
                const role = yield* Schema.decodeUnknownEffect(SetRole)(rows);
                const membersWhileLive = yield* postgresMembersAs(deployed.login.connectionUrl);

                return { role, membersWhileLive };
              }),
            ),
        }),
      ),
      withAdministrator,
    );

    const after = yield* Ref.get(adminsSeen);
    const used = after.slice(before.length);

    const loginSawAdmin = Array.some(used, ({ baseUsername }) => acting.membersWhileLive.includes(baseUsername));

    yield* encodeJson({ acting, loginSawAdmin, admins: used }).pipe(
      Effect.orDie,
      Effect.flatMap((details) => note("gate 3 administrator", details)),
    );

    expect(acting.role).toEqual([{ current_user: "postgres" }]);
    expect(used.length).toBe(1);

    for (const admin of used) {
      expect(admin.ttl).toBe(600);
      expect(admin.lifetimeSeconds).toBeGreaterThanOrEqual(595);
      expect(admin.lifetimeSeconds).toBeLessThanOrEqual(605);
      expect(admin.inheritedRoles).toEqual(["postgres"]);
    }

    yield* inspectRoles("gate administrator use", deployed);
    yield* passGate(3);
  }),
  gateTimeout,
);

const asOwner = (deployed: Deployed, step: string, statement: (owner: string) => SQL) =>
  GrantAdminConnection.pipe(
    Effect.flatMap((admin) =>
      admin.withAdmin({
        target: targetOf(deployed),
        use: (session) =>
          session.transaction(
            Effect.gen(function* () {
              const observation = yield* observeGrants(session, deployed.principal);
              const userTable = Array.findFirst(observation.inventory, ({ relation }) => relation === "user");

              if (Option.isNone(userTable)) {
                return yield* Effect.die("The user table has no owner the administrator can see.");
              }

              const { owner } = userTable.value;

              yield* session.rows("set local role owner", sql`set local role ${sql.identifier(owner)}`);
              yield* session.rows(step, statement(owner));

              return owner;
            }),
          ),
      }),
    ),
    withAdministrator,
  );

test(
  "gate 4: manual drift fails the read-only verifier, and an unchanged deploy leaves it",
  Effect.gen(function* () {
    yield* requireGate(3);

    const deployed = yield* latest;

    yield* asOwner(deployed, "drift", () => sql`revoke delete on "session" from ${sql.identifier(deployed.principal)}`);

    const drifted = yield* verifyAs(deployed, authGrantPolicy);
    const appliedBefore = yield* Ref.get(consumerApplied);
    const repeated = yield* deploy(grantedStack("AuthRuntime", "full"));
    const appliedAfter = yield* Ref.get(consumerApplied);
    const stillDrifted = yield* verifyAs(deployed, authGrantPolicy);
    const deleteSession = yield* attempt(deployed.login.connectionUrl, sql`delete from "session" where id = 'none'`);

    yield* encodeJson({
      drifted,
      stillDrifted,
      deleteSession,
      consumerUnchanged: appliedAfter.length === appliedBefore.length,
    }).pipe(
      Effect.orDie,
      Effect.flatMap((details) => note("gate 4 drift", details)),
    );

    expect(drifted).toEqual(["MissingGrants:session/DELETE"]);
    expect(repeated.consumer).toBe(deployed.consumer);
    expect(appliedAfter).toEqual(appliedBefore);
    expect(stillDrifted).toEqual(["MissingGrants:session/DELETE"]);
    expect(deleteSession).toBe("42501");

    yield* inspectRoles("unchanged deploy", deployed);
    yield* passGate(4);
  }),
  gateTimeout,
);

test(
  "gate 5: a tightened policy repairs the drift and revokes only the removed managed grant",
  Effect.gen(function* () {
    yield* requireGate(4);

    const tightened = yield* deploy(grantedStack("AuthRuntime", "tight"));

    yield* Ref.set(current, Option.some(tightened));

    const verified = yield* verifyAs(tightened, tightPolicy);
    const applied = yield* Ref.get(consumerApplied);

    const deleteVerification = yield* attempt(
      tightened.login.connectionUrl,
      sql`delete from "verification" where id = 'none'`,
    );

    const deleteSession = yield* attempt(tightened.login.connectionUrl, sql`delete from "session" where id = 'none'`);
    const managed = Array.map([...tightened.managed], ({ relation, privilege }) => `${relation}/${privilege}`).sort();

    yield* encodeJson({ managed, verified, deleteVerification, deleteSession, consumer: applied.at(-1) }).pipe(
      Effect.orDie,
      Effect.flatMap((details) => note("gate 5 tightened", details)),
    );

    expect(managed).toEqual(crudLabels(tightPolicy));
    expect(managed.length).toBe(15);
    expect(verified).toEqual(["verified"]);
    expect(deleteVerification).toBe("42501");
    expect(deleteSession).toBe("ran");
    expect(applied.at(-1)).toBe(`${tightened.login.username}/tight`);

    yield* inspectRoles("policy tightening", tightened);
    yield* passGate(5);
  }),
  gateTimeout,
);

test(
  "gate 6: an unattributed grant refuses a deploy, stays intact and withholds the consumer until the owner releases it",
  Effect.gen(function* () {
    yield* requireGate(5);

    const tightened = yield* latest;
    const login = tightened.login.connectionUrl;

    yield* asOwner(
      tightened,
      "foreign grant",
      () => sql`grant delete on "verification" to ${sql.identifier(tightened.principal)}`,
    );

    const appliedBefore = yield* Ref.get(consumerApplied);
    const refused = yield* Effect.exit(deploy(grantedStack("AuthRuntime", "full")));
    const appliedAfterRefusal = yield* Ref.get(consumerApplied);
    const foreignIntact = yield* attempt(login, sql`delete from "verification" where id = 'none'`);

    yield* inspectRoles("refused deploy", tightened);

    const release = (grants: ReadonlyArray<Grant>) =>
      releaseUnattributed({
        target: targetOf(tightened),
        roleId: tightened.login.id,
        policy: authGrantPolicy,
        managed: tightened.managed,
        grants,
      }).pipe(withAdministrator, Effect.exit);

    const overreach = yield* release([
      { relation: "verification", privilege: "DELETE" },
      { relation: "user", privilege: "SELECT" },
    ]);

    const afterOverreach = yield* attempt(login, sql`delete from "verification" where id = 'none'`);
    const released = yield* release([{ relation: "verification", privilege: "DELETE" }]);
    const afterRelease = yield* attempt(login, sql`delete from "verification" where id = 'none'`);
    const readAfterRelease = yield* attempt(login, sql`select 1 from "user" limit 0`);

    yield* inspectRoles("owner release", tightened);

    const recovered = yield* deploy(grantedStack("AuthRuntime", "full"));

    yield* Ref.set(current, Option.some(recovered));

    const appliedAfterRecovery = yield* Ref.get(consumerApplied);
    const verified = yield* verifyAs(recovered, authGrantPolicy);

    yield* encodeJson({
      refused: failureOf(refused),
      consumerUnchanged: appliedAfterRefusal.length === appliedBefore.length,
      foreignIntact,
      overreach: failureOf(overreach),
      afterOverreach,
      released: Exit.isSuccess(released) ? released.value : failureOf(released),
      afterRelease,
      readAfterRelease,
      recoveredManaged: recovered.managed.length,
      consumer: appliedAfterRecovery.at(-1),
      verified,
    }).pipe(
      Effect.orDie,
      Effect.flatMap((details) => note("gate 6 foreign grant", details)),
    );

    expect(failureOf(refused)).toBe("AuthRuntimeGrants.Conflict Unattributed:verification/DELETE");
    expect(appliedAfterRefusal).toEqual(appliedBefore);
    expect(foreignIntact).toBe("ran");
    expect(failureOf(overreach)).toBe("AuthRuntimeGrants.Conflict NotUnattributed:user/SELECT");
    expect(afterOverreach).toBe("ran");
    expect(Exit.isSuccess(released) ? released.value : failureOf(released)).toEqual([
      { relation: "verification", privilege: "DELETE" },
    ]);
    expect(afterRelease).toBe("42501");
    expect(readAfterRelease).toBe("ran");
    expect(Array.map([...recovered.managed], ({ relation, privilege }) => `${relation}/${privilege}`).sort()).toEqual(
      fullLabels,
    );
    expect(appliedAfterRecovery.at(-1)).toBe(`${recovered.login.username}/full`);
    expect(verified).toEqual(["verified"]);

    yield* inspectRoles("policy restored", recovered);
    yield* passGate(6);
  }),
  gateTimeout,
);

test(
  "gate 7: a new login replaces the grants, and the consumer moves to the new principal",
  Effect.gen(function* () {
    yield* requireGate(6);

    const previous = yield* latest;
    const replaced = yield* deploy(grantedStack("AuthRuntimeNext", "full"));

    yield* Ref.set(current, Option.some(replaced));

    const verified = yield* verifyAs(replaced, authGrantPolicy);
    const applied = yield* Ref.get(consumerApplied);
    const oldRole = yield* awaitApiAbsence(targetOf(previous), previous.login.id).pipe(withPlanetscaleApi);

    yield* encodeJson({
      previous: { loginId: previous.login.id, principal: previous.principal },
      next: { loginId: replaced.login.id, principal: replaced.principal },
      oldRole,
      verified,
      consumer: applied.at(-1),
    }).pipe(
      Effect.orDie,
      Effect.flatMap((details) => note("gate 7 replacement", details)),
    );

    expect(replaced.login.id).not.toBe(previous.login.id);
    expect(replaced.principal).not.toBe(previous.principal);
    expect(replaced.consumer).toBe(replaced.login.username);
    expect(applied.at(-1)).toBe(`${replaced.login.username}/full`);
    expect(verified).toEqual(["verified"]);

    yield* inspectRoles("role replacement", replaced);
    yield* passGate(7);
  }),
  gateTimeout,
);

test(
  "gate 8: removing the grants revokes every managed grant while the login and the database remain",
  Effect.gen(function* () {
    yield* requireGate(7);

    const granted = yield* latest;
    const removed = yield* deploy(ungrantedStack("AuthRuntimeNext"));
    const login = removed.login.connectionUrl;

    const remaining = yield* withSession("grants after removal", login, (session) =>
      observeGrants(session, granted.principal),
    );

    const effective = Array.map(remaining.effective, ({ relation, privilege }) => `${relation}/${privilege}`);

    const user = yield* attempt(login, sql`select 1 from "user" limit 0`);
    const session = yield* attempt(login, sql`select 1 from "session" limit 0`);
    const account = yield* attempt(login, sql`select 1 from "account" limit 0`);
    const verification = yield* attempt(login, sql`select 1 from "verification" limit 0`);
    const refusals = { user, session, account, verification };

    yield* encodeJson({ loginId: removed.login.id, grants: remaining.grants, effective, refusals }).pipe(
      Effect.orDie,
      Effect.flatMap((details) => note("gate 8 removal", details)),
    );

    expect(removed.login.id).toBe(granted.login.id);
    expect(remaining.grants).toEqual([]);
    expect(effective).toEqual([]);
    expect(refusals).toEqual({ user: "42501", session: "42501", account: "42501", verification: "42501" });

    yield* inspectRoles("grants removal", removed);
    yield* passGate(8);
  }),
  gateTimeout,
);

afterAll(
  Effect.gen(function* () {
    const gates = yield* Ref.get(gatesPassed);

    yield* encodeJson({ gatesPassed: gates }).pipe(
      Effect.orDie,
      Effect.flatMap((details) => note("gates passed before teardown", details)),
      Effect.ignore,
    );

    return yield* ownership.settle;
  }),
  hookTimeout,
);
