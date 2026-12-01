import * as Alchemy from "alchemy";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { sql } from "drizzle-orm";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle";
import * as Planetscale from "@alchemy.run/planetscale";
import * as PlanetscaleApi from "@distilled.cloud/planetscale";
import type { Credentials } from "@distilled.cloud/planetscale/Credentials";

import { type AuthGrantPolicy, authGrantPolicy } from "@pourover/backend/auth/AuthGrantPolicy";
import { AuthRuntimeGrants, AuthRuntimeGrantsProvider } from "@pourover/backend/auth/AuthRuntimeGrants";
import { authRuntimeGrantsFor } from "@pourover/backend/auth/authRuntimeGrantsFor";
import {
  type BranchTarget,
  GrantAdminConnection,
  type GrantAdminConnectionService,
} from "@pourover/backend/auth/GrantAdminConnection";
import { identity } from "@pourover/backend/auth/GrantCatalog";
import type { GrantSession } from "@pourover/backend/auth/GrantSql";

import { platformProviders } from "../../src/providers.ts";

export const stackName = "PvRuntimeGrants";

export const stage = "grantsg1";

// Alchemy names the database `<stack>-<id>-<stage>-<suffix>` in lowercase (`alchemy/src/PhysicalName.ts:66-98`), and
// this stack's name is short enough that the name is never cut.
export const databasePrefix = "pvruntimegrants-grantsdatabase";

export const PlanetscaleApiLive = Planetscale.fromAuthProvider().pipe(Layer.provide(Planetscale.Auth.PlanetscaleAuth));

export type PolicyVariant = "full" | "tight";

export type LoginVariant = "AuthRuntime" | "AuthRuntimeNext";

export const tightPolicy: AuthGrantPolicy = {
  ...authGrantPolicy,
  allowed: Array.map(authGrantPolicy.allowed, (entry) =>
    entry.relation === "verification"
      ? { relation: entry.relation, privileges: Array.filter(entry.privileges, (privilege) => privilege !== "DELETE") }
      : entry,
  ),
};

type ConsumerProps = { user: string; policy: string };

type Consumer = Resource<"GrantsCloud.Consumer", ConsumerProps, ConsumerProps>;

const Consumer = Resource<Consumer>("GrantsCloud.Consumer");

export const consumerApplied = Ref.makeUnsafe<ReadonlyArray<string>>([]);

const ConsumerProvider = Provider.succeed(Consumer, {
  reconcile: ({ news }) =>
    Ref.update(consumerApplied, (applied) => [...applied, `${news.user}/${news.policy}`]).pipe(Effect.as(news)),
  delete: () => Effect.void,
  read: ({ output }) => Effect.succeed(output),
});

export type AdminWitness = {
  readonly id: string;
  readonly baseUsername: string;
  readonly ttl: number | null;
  readonly lifetimeSeconds: number | null;
  readonly inheritedRoles: ReadonlyArray<string>;
  readonly currentUser: string;
  readonly sessionUser: string;
  readonly ssl: boolean;
};

export const adminsSeen = Ref.makeUnsafe<ReadonlyArray<AdminWitness>>([]);

export const witnessFailures = Ref.makeUnsafe<ReadonlyArray<string>>([]);

const TlsRow = Schema.Tuple([Schema.Struct({ ssl: Schema.Boolean })]);

export const tlsOf = (session: GrantSession) =>
  session.rows("tls", sql`select ssl from pg_stat_ssl where pid = pg_backend_pid()`).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(TlsRow)),
    Effect.map(([row]) => row.ssl),
  );

export const liveRoles = (target: BranchTarget) =>
  PlanetscaleApi.listRoles({ ...target, per_page: 100 }).pipe(
    Effect.map((page) => Array.filter(page.data, (role) => role.deleted_at === null && role.dropped_at === null)),
  );

const lifetimeOf = (createdAt: string, expiresAt: string | null) =>
  expiresAt === null ? null : Math.round((Date.parse(expiresAt) - Date.parse(createdAt)) / 1000);

type ApiContext = Context.Context<Credentials | HttpClient.HttpClient>;

const witness = Effect.fnUntraced(
  function* (api: ApiContext, target: BranchTarget, session: GrantSession) {
    const seen = yield* identity(session);
    const ssl = yield* tlsOf(session);
    const roles = yield* liveRoles(target).pipe(Effect.provideContext(api));
    const listed = Array.filter(roles, (role) => role.base_username === seen.current_user);
    const [admin] = listed;

    if (admin === undefined || listed.length > 1) {
      return yield* Ref.update(witnessFailures, (all) => [...all, `admin listed ${listed.length} times`]);
    }

    const witnessed: AdminWitness = {
      id: admin.id,
      baseUsername: admin.base_username,
      ttl: admin.ttl,
      lifetimeSeconds: lifetimeOf(admin.created_at, admin.expires_at),
      inheritedRoles: [...admin.inherited_roles],
      currentUser: seen.current_user,
      sessionUser: seen.session_user,
      ssl,
    };

    return yield* Ref.update(adminsSeen, (all) => [...all, witnessed]);
  },
  Effect.catchCause((cause) =>
    Ref.update(witnessFailures, (all) => [
      ...all,
      `witness ${Option.getOrElse(
        Option.map(Cause.findErrorOption(cause), (error) => error._tag),
        () => "defect",
      )}`,
    ]),
  ),
);

const WitnessedAdmin = Layer.effect(
  GrantAdminConnection,
  Effect.gen(function* () {
    const admin = yield* GrantAdminConnection;
    const api = yield* Effect.context<Credentials | HttpClient.HttpClient>();

    const withAdmin: GrantAdminConnectionService["withAdmin"] = ({ target, use }) =>
      admin.withAdmin({ target, use: (session) => witness(api, target, session).pipe(Effect.andThen(use(session))) });

    return { principalOf: admin.principalOf, withAdmin } satisfies GrantAdminConnectionService;
  }),
).pipe(Layer.provide(GrantAdminConnection.planetscale));

export const fixtureAdmin = WitnessedAdmin.pipe(Layer.provideMerge(PlanetscaleApiLive));

export const fixtureProviders = Layer.mergeAll(
  ConsumerProvider,
  AuthRuntimeGrantsProvider.pipe(Layer.provide(fixtureAdmin), Layer.orDie),
).pipe(Layer.provideMerge(platformProviders));

const fixtureDatabase = Effect.gen(function* () {
  const migrations = yield* Drizzle.Schema("AppSchema", {
    schema: "../../packages/db/src/schema/relationships.ts",
    out: "../../packages/db/migrations",
  });

  return yield* Planetscale.PostgresDatabase("GrantsDatabase", {
    region: { slug: "eu-central" },
    clusterSize: "PS_5",
    replicas: 0,
    deletionProtection: false,
    migrations,
  });
});

const targetOf = (database: Planetscale.PostgresDatabase) => ({
  organization: database.organization,
  database: database.name,
  branch: "main" as const,
});

const grantsFor = (role: Planetscale.PostgresRole, database: Planetscale.PostgresDatabase, policy: PolicyVariant) =>
  policy === "full"
    ? authRuntimeGrantsFor(role, database)
    : AuthRuntimeGrants("AuthRuntimeGrants", {
        target: { organization: role.organization, database: role.database, branch: role.branch },
        role: { id: role.id, connectionUrl: role.connectionUrl, origin: role.origin, pooledOrigin: role.pooledOrigin },
        policy: tightPolicy,
        schemaRevision: database.migrationsHashes,
      });

// The login, its grants for the policy and the consumer of the grants' origin. The origin's user is the login's
// connection username, `<principal>.<routing suffix>` on PlanetScale; the SQL principal is its base username
// (measured in the first cloud run).
export const grantedStack = (login: LoginVariant, policy: PolicyVariant) =>
  Alchemy.Stack(
    stackName,
    { providers: fixtureProviders, state: Cloudflare.state() },
    Effect.gen(function* () {
      const database = yield* fixtureDatabase;
      const role = yield* Planetscale.PostgresRole(login, { database, branch: "main", inheritedRoles: [] });
      const grants = yield* grantsFor(role, database, policy);
      const consumer = yield* Consumer("Consumer", { user: grants.origin.user, policy });

      return {
        target: targetOf(database),
        login: { id: role.id, username: role.username, connectionUrl: role.connectionUrl },
        principal: grants.principal,
        managed: grants.managed,
        serverVersion: grants.serverVersion,
        publicBaseline: grants.publicBaseline,
        consumer: consumer.user,
      };
    }),
  );

export const ungrantedStack = (login: LoginVariant) =>
  Alchemy.Stack(
    stackName,
    { providers: fixtureProviders, state: Cloudflare.state() },
    Effect.gen(function* () {
      const database = yield* fixtureDatabase;
      const role = yield* Planetscale.PostgresRole(login, { database, branch: "main", inheritedRoles: [] });

      return {
        target: targetOf(database),
        login: { id: role.id, username: role.username, connectionUrl: role.connectionUrl },
      };
    }),
  );
