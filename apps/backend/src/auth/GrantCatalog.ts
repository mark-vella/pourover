import { type SQL, sql } from "drizzle-orm";
import * as Array from "effect/Array";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Schema from "effect/Schema";

import {
  type AuthGrantPolicy,
  Census,
  type Grant,
  TablePrivilege,
  censusOf,
  desiredGrants,
  differenceOf,
  grantKey,
  sortGrants,
} from "./AuthGrantPolicy.ts";
import { type GrantSession, GrantSqlFailed } from "./GrantSql.ts";

const decodeRows =
  <A, I>(schema: Schema.Codec<A, I>, step: string) =>
  (rows: ReadonlyArray<unknown>) =>
    Schema.decodeUnknownEffect(Schema.Array(schema))(rows).pipe(
      Effect.mapError(() =>
        GrantSqlFailed.make({ step, phase: "query", sqlstate: null, errorClass: "UnexpectedRowShape" }),
      ),
    );

const decodeOne =
  <A, I>(schema: Schema.Codec<A, I>, step: string) =>
  (rows: ReadonlyArray<unknown>) =>
    Schema.decodeUnknownEffect(Schema.Tuple([schema]))(rows).pipe(
      Effect.mapBoth({
        onSuccess: ([row]) => row,
        onFailure: () =>
          GrantSqlFailed.make({ step, phase: "query", sqlstate: null, errorClass: "UnexpectedRowShape" }),
      }),
    );

const Identity = Schema.Struct({
  current_user: Schema.String,
  session_user: Schema.String,
  server_version_num: Schema.Int,
});

export const identity = (session: GrantSession) =>
  session
    .rows(
      "identity",
      sql`select current_user::text as current_user, session_user::text as session_user,
        current_setting('server_version_num')::int as server_version_num`,
    )
    .pipe(Effect.flatMap(decodeOne(Identity, "identity")));

const AclRow = Schema.Struct({
  relation: Schema.String,
  privilege: Schema.String,
  grantor: Schema.String,
  grantable: Schema.Boolean,
});

const Relation = Schema.Struct({ relation: Schema.String, kind: Schema.String, owner: Schema.String });

const Named = Schema.Struct({ name: Schema.String });

const EffectivePrivilege = Schema.Struct({ relation: Schema.String, privilege: Schema.String });

const OutsideAccess = Schema.Struct({ qualified: Schema.String, privilege: Schema.String });

const Principal = Schema.Struct({
  visible: Schema.Boolean,
  rolsuper: Schema.Boolean,
  rolcreaterole: Schema.Boolean,
  rolcreatedb: Schema.Boolean,
  rolreplication: Schema.Boolean,
  rolbypassrls: Schema.Boolean,
  owned: Schema.Int,
  default_acls: Schema.Int,
  column_grants: Schema.Int,
  schema_create: Schema.Boolean,
  database_create: Schema.Boolean,
  schema_usage: Schema.Boolean,
  database_connect: Schema.Boolean,
  database_temporary: Schema.Boolean,
});

export type GrantObservation = {
  readonly serverVersion: number;
  readonly inventory: ReadonlyArray<typeof Relation.Type>;
  readonly principal: typeof Principal.Type;
  readonly grants: ReadonlyArray<typeof AclRow.Type>;
  readonly memberships: ReadonlyArray<string>;
  readonly effective: ReadonlyArray<typeof EffectivePrivilege.Type>;
  readonly publicEffective: ReadonlyArray<typeof EffectivePrivilege.Type>;
  // Relation and sequence privileges, and schema CREATE, the principal holds in application schemas other than
  // `public`, which the policy does not cover.
  readonly outside: ReadonlyArray<typeof OutsideAccess.Type>;
  readonly definers: ReadonlyArray<string>;
};

const relationKinds = sql`('r', 'p', 'v', 'm', 'f', 'S')`;

const applicationSchema = (namespace: SQL) => sql`${namespace} <> 'information_schema' and ${namespace} !~ '^pg_'`;

// MAINTAIN is a table privilege from PostgreSQL 17 (server_version_num 170000).
const tablePrivilegesFor = (serverVersion: number) =>
  serverVersion >= 170_000
    ? sql`(values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER'), ('MAINTAIN'))`
    : sql`(values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER'))`;

// A sequence's privileges are its own: USAGE, which the table functions do not know, allows nextval.
const relationAccess = (grantee: string, serverVersion: number) =>
  sql`select c.oid, n.nspname, c.relname, p.privilege
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
      cross join ${tablePrivilegesFor(serverVersion)} as p(privilege)
    where c.relkind in ('r', 'p', 'v', 'm', 'f') and ${applicationSchema(sql`n.nspname`)}
      and (has_table_privilege(${grantee}, c.oid, p.privilege)
        or (p.privilege in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
          and has_any_column_privilege(${grantee}, c.oid, p.privilege)))
    union all
    select c.oid, n.nspname, c.relname, p.privilege
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
      cross join (values ('USAGE'), ('SELECT'), ('UPDATE')) as p(privilege)
    where c.relkind = 'S' and ${applicationSchema(sql`n.nspname`)}
      and has_sequence_privilege(${grantee}, c.oid, p.privilege)`;

const effectiveOf = (session: GrantSession, grantee: string, serverVersion: number) =>
  session
    .rows(
      "effective privileges",
      sql`select a.relname::text as relation, a.privilege from (${relationAccess(grantee, serverVersion)}) a
        where a.nspname = 'public' order by 1, 2`,
    )
    .pipe(Effect.flatMap(decodeRows(EffectivePrivilege, "effective privileges")));

const outsideOf = (session: GrantSession, principal: string, serverVersion: number) =>
  session
    .rows(
      "access outside the policy schema",
      sql`select format('%I.%I', a.nspname, a.relname) as qualified, a.privilege
          from (${relationAccess(principal, serverVersion)}) a where a.nspname <> 'public'
        union all
        select quote_ident(n.nspname), 'CREATE' from pg_namespace n
          where n.nspname <> 'public' and ${applicationSchema(sql`n.nspname`)}
            and has_schema_privilege(${principal}, n.oid, 'CREATE')
        order by 1, 2`,
    )
    .pipe(Effect.flatMap(decodeRows(OutsideAccess, "access outside the policy schema")));

// Reads only catalogs PostgreSQL exposes to every role.
export const observe = Effect.fn("AuthRuntimeGrants.observe")(function* (session: GrantSession, principal: string) {
  const { server_version_num: serverVersion } = yield* identity(session);

  const inventory = yield* session
    .rows(
      "relation inventory",
      sql`select c.relname::text as relation, c.relkind::text as kind, pg_get_userbyid(c.relowner)::text as owner
        from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ${relationKinds} order by 1`,
    )
    .pipe(Effect.flatMap(decodeRows(Relation, "relation inventory")));

  const exists = yield* session
    .rows("principal exists", sql`select exists (select 1 from pg_roles where rolname = ${principal}) as visible`)
    .pipe(Effect.flatMap(decodeOne(Schema.Struct({ visible: Schema.Boolean }), "principal exists")));

  // The privilege functions fail on a role name that does not exist, so an absent principal is observed as holding
  // nothing; `visible: false` keeps that from passing as an empty grant set.
  if (!exists.visible) {
    return {
      serverVersion,
      inventory,
      principal: {
        visible: false,
        rolsuper: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolreplication: false,
        rolbypassrls: false,
        owned: 0,
        default_acls: 0,
        column_grants: 0,
        schema_create: false,
        database_create: false,
        schema_usage: false,
        database_connect: false,
        database_temporary: false,
      },
      grants: [],
      memberships: [],
      effective: [],
      publicEffective: [],
      outside: [],
      definers: [],
    } satisfies GrantObservation;
  }

  const principalRows = yield* session
    .rows(
      "principal",
      sql`with r as (select * from pg_roles where rolname = ${principal})
        select exists (select 1 from r) as visible,
          coalesce((select rolsuper from r), false) as rolsuper,
          coalesce((select rolcreaterole from r), false) as rolcreaterole,
          coalesce((select rolcreatedb from r), false) as rolcreatedb,
          coalesce((select rolreplication from r), false) as rolreplication,
          coalesce((select rolbypassrls from r), false) as rolbypassrls,
          ((select count(*) from pg_class where relowner = (select oid from r))
            + (select count(*) from pg_namespace where nspowner = (select oid from r))
            + (select count(*) from pg_proc where proowner = (select oid from r))
            + (select count(*) from pg_database where datdba = (select oid from r)))::int as owned,
          (select count(*) from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
            where d.defaclrole = (select oid from r) or a.grantee = (select oid from r))::int as default_acls,
          (select count(*) from pg_attribute att join pg_class c on c.oid = att.attrelid
            cross join lateral aclexplode(att.attacl) a
            where att.attacl is not null and a.grantee = (select oid from r))::int as column_grants,
          has_schema_privilege(${principal}, 'public', 'CREATE') as schema_create,
          has_database_privilege(${principal}, current_database(), 'CREATE') as database_create,
          has_schema_privilege(${principal}, 'public', 'USAGE') as schema_usage,
          has_database_privilege(${principal}, current_database(), 'CONNECT') as database_connect,
          has_database_privilege(${principal}, current_database(), 'TEMP') as database_temporary`,
    )
    .pipe(Effect.flatMap(decodeOne(Principal, "principal")));

  const grants = yield* session
    .rows(
      "grants to principal",
      sql`select c.relname::text as relation, a.privilege_type::text as privilege,
          pg_get_userbyid(a.grantor)::text as grantor, a.is_grantable as grantable
        from pg_class c cross join lateral aclexplode(
          coalesce(c.relacl, acldefault(case when c.relkind = 'S' then 's' else 'r' end::"char", c.relowner))) a
        where c.relnamespace = 'public'::regnamespace and c.relkind in ${relationKinds}
          and a.grantee = (select oid from pg_roles where rolname = ${principal})
        order by 1, 2`,
    )
    .pipe(Effect.flatMap(decodeRows(AclRow, "grants to principal")));

  const memberships = yield* session
    .rows(
      "memberships",
      sql`select r.rolname::text as name from pg_roles r
        where r.rolname <> ${principal}
          and (pg_has_role(${principal}, r.oid, 'MEMBER') or pg_has_role(${principal}, r.oid, 'SET'))
        order by 1`,
    )
    .pipe(Effect.flatMap(decodeRows(Named, "memberships")));

  const effective = yield* effectiveOf(session, principal, serverVersion);
  const publicEffective = yield* effectiveOf(session, "public", serverVersion);
  const outside = yield* outsideOf(session, principal, serverVersion);

  const definers = yield* session
    .rows(
      "security definer routines",
      sql`select format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)) as name
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.prosecdef and ${applicationSchema(sql`n.nspname`)}
          and has_function_privilege(${principal}, p.oid, 'EXECUTE')
        order by 1`,
    )
    .pipe(Effect.flatMap(decodeRows(Named, "security definer routines")));

  return {
    serverVersion,
    inventory,
    principal: principalRows,
    grants,
    memberships: Array.map(memberships, ({ name }) => name),
    effective,
    publicEffective,
    outside,
    definers: Array.map(definers, ({ name }) => name),
  } satisfies GrantObservation;
});

export type GrantFinding = Data.TaggedEnum<{
  ObserverBlind: { readonly missing: ReadonlyArray<string> };
  Unclassified: { readonly census: Data.TaggedEnum.Value<Census, "Unclassified"> };
  StableOwnerMissing: { readonly owners: ReadonlyArray<string> };
  MissingGrants: { readonly grants: ReadonlyArray<Grant> };
  ManagedExtra: { readonly grants: ReadonlyArray<Grant> };
  Unattributed: { readonly grants: ReadonlyArray<string> };
  ForeignGrantor: { readonly grants: ReadonlyArray<string> };
  GrantOption: { readonly grants: ReadonlyArray<string> };
  ElevatedPrincipal: { readonly reasons: ReadonlyArray<string> };
  Memberships: { readonly roles: ReadonlyArray<string> };
  SecurityDefiner: { readonly routines: ReadonlyArray<string> };
  PublicAccess: { readonly privileges: ReadonlyArray<string> };
  EffectiveMismatch: { readonly unexpected: ReadonlyArray<string>; readonly missing: ReadonlyArray<string> };
  OutsideScope: { readonly access: ReadonlyArray<string> };
}>;

export const GrantFinding = Data.taggedEnum<GrantFinding>();

export type Assessment = {
  readonly owner: string | null;
  readonly findings: ReadonlyArray<GrantFinding>;
  // Recorded grants no longer desired, to revoke, and desired grants not held, to grant. Empty unless every finding
  // is one reconcile may fix.
  readonly revoke: ReadonlyArray<Grant>;
  readonly grant: ReadonlyArray<Grant>;
};

const isRepairable = (finding: GrantFinding) =>
  GrantFinding.$is("MissingGrants")(finding) || GrantFinding.$is("ManagedExtra")(finding);

export const blockingOf = (findings: ReadonlyArray<GrantFinding>) =>
  Array.filter(findings, (finding) => !isRepairable(finding));

const isTablePrivilege = Schema.is(TablePrivilege);

const nonEmpty = <A>(entries: ReadonlyArray<A>, finding: (entries: ReadonlyArray<A>) => GrantFinding) =>
  entries.length > 0 ? [finding(entries)] : [];

const when = (condition: boolean, finding: () => GrantFinding): ReadonlyArray<GrantFinding> =>
  condition ? [finding()] : [];

const elevationReasons = (principal: GrantObservation["principal"]): ReadonlyArray<string> =>
  Array.flatMap(
    [
      [principal.rolsuper, "superuser"],
      [principal.rolcreaterole, "createrole"],
      [principal.rolcreatedb, "createdb"],
      [principal.rolreplication, "replication"],
      [principal.rolbypassrls, "bypassrls"],
      [principal.owned > 0, "owns objects"],
      [principal.default_acls > 0, "default privileges"],
      [principal.column_grants > 0, "column privileges"],
      [principal.schema_create, "schema CREATE"],
      [principal.database_create, "database CREATE"],
      [!principal.schema_usage, "no schema USAGE"],
      [!principal.database_connect, "no database CONNECT"],
    ],
    ([held, reason]) => (held === true ? [String(reason)] : []),
  );

// `managed` is the exact set of grants this resource recorded as its own. Every managed grant has the table owner as
// grantor, so PostgreSQL cannot tell a grant this resource made from another grant by the same owner. A held grant
// that is not recorded is therefore a conflict, never adopted or revoked.
export const assess = (
  policy: AuthGrantPolicy,
  managed: ReadonlyArray<Grant>,
  observation: GrantObservation,
): Assessment => {
  const desired = desiredGrants(policy);
  const present = new Set(Array.map(observation.inventory, ({ relation }) => relation));
  const allowedRelations = Array.map(policy.allowed, ({ relation }) => relation);

  const census = censusOf(
    policy,
    Array.map(observation.inventory, ({ relation }) => relation),
  );

  const owners = [
    ...new Set(
      Function.pipe(
        observation.inventory,
        Array.filter(({ relation }) => allowedRelations.includes(relation)),
        Array.map(({ owner }) => owner),
      ),
    ),
  ];

  const owner =
    owners.length === 1 && Array.every(allowedRelations, (relation) => present.has(relation))
      ? (owners[0] ?? null)
      : null;

  const label = (row: { readonly relation: string; readonly privilege: string }) => `${row.relation}/${row.privilege}`;

  const held = sortGrants(
    Array.flatMap(observation.grants, (row) =>
      isTablePrivilege(row.privilege) && row.grantor === owner
        ? [{ relation: row.relation, privilege: row.privilege }]
        : [],
    ),
  );

  const nonTable = Function.pipe(
    observation.grants,
    Array.filter((row) => !isTablePrivilege(row.privilege)),
    Array.map(label),
  );

  const recorded = new Set(Array.map(managed, grantKey));
  const missing = differenceOf(desired, held);
  const extra = Array.filter(differenceOf(held, desired), (grant) => recorded.has(grantKey(grant)));

  const effective = new Set(Array.map(observation.effective, label));
  const desiredLabels = new Set(Array.map(desired, grantKey));
  const explained = new Set(Array.map(held, grantKey));
  const missingLabels = new Set(Array.map(missing, grantKey));

  const unexplained = Array.filter([...effective], (entry) => !desiredLabels.has(entry) && !explained.has(entry));

  const missingUnexplained = Array.filter(
    [...desiredLabels],
    (entry) => !effective.has(entry) && !missingLabels.has(entry),
  );

  const findings: ReadonlyArray<GrantFinding> = [
    ...when(!observation.principal.visible, () => GrantFinding.ObserverBlind({ missing: ["pg_roles principal"] })),
    ...Census.$match(census, {
      Classified: () => [],
      Unclassified: (unclassified) => [GrantFinding.Unclassified({ census: unclassified })],
    }),
    ...when(owner === null, () => GrantFinding.StableOwnerMissing({ owners })),
    ...nonEmpty(
      Function.pipe(
        observation.grants,
        Array.filter((row) => owner === null || row.grantor !== owner),
        Array.map(label),
      ),
      (grants) => GrantFinding.ForeignGrantor({ grants }),
    ),
    ...nonEmpty(
      Function.pipe(
        observation.grants,
        Array.filter((row) => row.grantable),
        Array.map(label),
      ),
      (grants) => GrantFinding.GrantOption({ grants }),
    ),
    ...nonEmpty([...Array.map(differenceOf(held, managed), grantKey), ...nonTable], (grants) =>
      GrantFinding.Unattributed({ grants }),
    ),
    ...nonEmpty(elevationReasons(observation.principal), (reasons) => GrantFinding.ElevatedPrincipal({ reasons })),
    ...nonEmpty(observation.memberships, (roles) => GrantFinding.Memberships({ roles })),
    ...nonEmpty(observation.definers, (routines) => GrantFinding.SecurityDefiner({ routines })),
    ...nonEmpty(Array.map(observation.publicEffective, label), (privileges) =>
      GrantFinding.PublicAccess({ privileges }),
    ),
    ...nonEmpty(missing, (grants) => GrantFinding.MissingGrants({ grants })),
    ...nonEmpty(extra, (grants) => GrantFinding.ManagedExtra({ grants })),
    ...when(unexplained.length > 0 || missingUnexplained.length > 0, () =>
      GrantFinding.EffectiveMismatch({ unexpected: unexplained, missing: missingUnexplained }),
    ),
    ...nonEmpty(
      Array.map(observation.outside, ({ qualified, privilege }) => `${qualified}/${privilege}`),
      (access) => GrantFinding.OutsideScope({ access }),
    ),
  ];

  const fixable = blockingOf(findings).length === 0;

  return { owner, findings, revoke: fixable ? extra : [], grant: fixable ? missing : [] };
};
