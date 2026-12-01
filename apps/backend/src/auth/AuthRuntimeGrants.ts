import { Unowned } from "alchemy/AdoptPolicy";
import type { Input } from "alchemy/Input";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { sql } from "drizzle-orm";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import type { PostgresOrigin } from "@alchemy.run/planetscale/Postgres/PostgresOrigin";

import { type AuthGrantPolicy, type Grant, desiredGrants, grantKey } from "./AuthGrantPolicy.ts";
import {
  type BranchTarget,
  GrantAdminConnection,
  type GrantAdminConnectionService,
  GrantTargetMissing,
} from "./GrantAdminConnection.ts";
import { GrantFinding, type GrantObservation, assess, blockingOf, identity, observe } from "./GrantCatalog.ts";
import { type GrantSession, withSession } from "./GrantSql.ts";

// @public -- the failure contract of the grant operations; deploy callers match its tag and findings.
export class GrantConflict extends Schema.TaggedError<GrantConflict, { readonly brand: unique symbol }>()(
  "AuthRuntimeGrants.Conflict",
  {
    findings: Schema.Array(Schema.String),
  },
) {}

// @public -- the failure contract of the grant operations; deploy callers match its tag and stage.
export class GrantVerificationFailed extends Schema.TaggedError<
  GrantVerificationFailed,
  { readonly brand: unique symbol }
>()("AuthRuntimeGrants.VerificationFailed", {
  stage: Schema.Literals(["in-transaction", "post-commit", "read-only"]),
  findings: Schema.Array(Schema.String),
}) {}

type RuntimeLogin = {
  readonly id: string;
  readonly connectionUrl: Redacted.Redacted;
  readonly origin: PostgresOrigin;
  readonly pooledOrigin: PostgresOrigin;
};

export interface AuthRuntimeGrantsProps {
  /** The branch holding the auth tables. */
  target: BranchTarget;
  /** The restricted runtime login the grants are for. A new role ID replaces this resource. */
  role: RuntimeLogin;
  policy: AuthGrantPolicy;
  /** Migration file hashes of the migrated database or branch, so a schema change verifies again. */
  schemaRevision: Record<string, string>;
}

export interface AuthRuntimeGrantsAttributes {
  roleId: string;
  principal: string;
  target: BranchTarget;
  /** The exact grants this resource holds for the principal; deletion revokes only these. */
  managed: ReadonlyArray<Grant>;
  /** Findings from the last observation; empty after reconcile. */
  drift: ReadonlyArray<string>;
  serverVersion: number;
  /** Database privileges every role holds through PUBLIC, which this resource neither grants nor revokes. */
  publicBaseline: { schemaUsage: boolean; connect: boolean; temporary: boolean };
  /** The login's direct origin, emitted only after reconcile verified the grants and removed its administrator. */
  origin: PostgresOrigin;
  pooledOrigin: PostgresOrigin;
}

export type AuthRuntimeGrants = Resource<
  "Pourover.AuthRuntimeGrants",
  AuthRuntimeGrantsProps,
  AuthRuntimeGrantsAttributes
>;

export const AuthRuntimeGrants = Resource<AuthRuntimeGrants>("Pourover.AuthRuntimeGrants");

const listed =
  (tag: string) =>
  ({ grants }: { readonly grants: ReadonlyArray<string> }) =>
    Array.map(grants, (grant) => `${tag}:${grant}`);

const describe = GrantFinding.$match({
  ObserverBlind: ({ missing }) => Array.map(missing, (entry) => `ObserverBlind:${entry}`),
  Unclassified: ({ census }) => [
    ...Array.map(census.unclassified, (relation) => `Unclassified:${relation}`),
    ...Array.map(census.missingAllowed, (relation) => `MissingAllowed:${relation}`),
    ...Array.map(census.overlapping, (relation) => `Overlapping:${relation}`),
  ],
  StableOwnerMissing: ({ owners }) => [`StableOwnerMissing:${Array.join(owners, ",")}`],
  MissingGrants: ({ grants }) => Array.map(grants, (grant) => `MissingGrants:${grantKey(grant)}`),
  ManagedExtra: ({ grants }) => Array.map(grants, (grant) => `ManagedExtra:${grantKey(grant)}`),
  Unattributed: listed("Unattributed"),
  ForeignGrantor: listed("ForeignGrantor"),
  GrantOption: listed("GrantOption"),
  ElevatedPrincipal: ({ reasons }) => Array.map(reasons, (reason) => `ElevatedPrincipal:${reason}`),
  Memberships: ({ roles }) => Array.map(roles, (role) => `Membership:${role}`),
  SecurityDefiner: ({ routines }) => Array.map(routines, (routine) => `SecurityDefiner:${routine}`),
  PublicAccess: ({ privileges }) => Array.map(privileges, (privilege) => `PublicAccess:${privilege}`),
  EffectiveMismatch: ({ unexpected, missing }) => [
    ...Array.map(unexpected, (entry) => `EffectiveUnexpected:${entry}`),
    ...Array.map(missing, (entry) => `EffectiveMissing:${entry}`),
  ],
  OutsideScope: ({ access }) => Array.map(access, (entry) => `OutsideScope:${entry}`),
});

const describeFindings = (findings: ReadonlyArray<GrantFinding>) => Array.flatMap(findings, describe);

const publicBaselineOf = (observation: GrantObservation) => ({
  schemaUsage: observation.principal.schema_usage,
  connect: observation.principal.database_connect,
  temporary: observation.principal.database_temporary,
});

const observeAs = (step: string, connectionUrl: Redacted.Redacted, principal: string) =>
  withSession(
    step,
    connectionUrl,
    Effect.fnUntraced(function* (session) {
      const seen = yield* identity(session);

      if (seen.current_user !== principal || seen.session_user !== principal) {
        return yield* GrantTargetMissing.make({ roleId: principal, reason: "login principal mismatch" });
      }

      return yield* observe(session, principal);
    }),
  );

// The read-only check: the runtime login observes its own access and compares it with the recorded grants. It holds
// no administrator and changes nothing.
export const verifyGrants = Effect.fn("AuthRuntimeGrants.verify")(function* (
  login: { readonly connectionUrl: Redacted.Redacted; readonly principal: string },
  policy: AuthGrantPolicy,
  managed: ReadonlyArray<Grant>,
) {
  const observation = yield* observeAs("verify as runtime login", login.connectionUrl, login.principal);
  const findings = describeFindings(assess(policy, managed, observation).findings);

  if (findings.length > 0) {
    return yield* GrantVerificationFailed.make({ stage: "read-only", findings });
  }

  return observation;
});

const statement = (verb: "grant" | "revoke", grant: Grant, principal: string) =>
  verb === "grant"
    ? sql`grant ${sql.raw(grant.privilege)} on table ${sql.identifier("public")}.${sql.identifier(grant.relation)} to ${sql.identifier(principal)}`
    : sql`revoke ${sql.raw(grant.privilege)} on table ${sql.identifier("public")}.${sql.identifier(grant.relation)} from ${sql.identifier(principal)} restrict`;

const Acting = Schema.Tuple([Schema.Struct({ current_user: Schema.String })]);

const actAsOwner = Effect.fnUntraced(function* (session: GrantSession, owner: string) {
  yield* session.rows("set local role", sql`set local role ${sql.identifier(owner)}`);

  const rows = yield* session.rows("acting role", sql`select current_user::text as current_user`);

  const [acting] = yield* Schema.decodeUnknownEffect(Acting)(rows).pipe(
    Effect.mapError(() => GrantConflict.make({ findings: ["StableOwnerMissing:unreadable"] })),
  );

  return yield* acting.current_user === owner
    ? Effect.succeed(owner)
    : Effect.fail(GrantConflict.make({ findings: [`StableOwnerMissing:acting as ${acting.current_user}`] }));
});

const reconcileGrants = Effect.fnUntraced(function* (
  admin: GrantAdminConnectionService,
  props: AuthRuntimeGrantsProps,
  output: AuthRuntimeGrantsAttributes | undefined,
) {
  const principal = yield* admin.principalOf({ target: props.target, roleId: props.role.id });

  if (output !== undefined && output.principal !== principal) {
    return yield* GrantConflict.make({ findings: [`PrincipalChanged:${output.principal}`] });
  }

  const recorded = output?.managed ?? [];
  const desired = desiredGrants(props.policy);

  yield* observeAs("runtime login identity", props.role.connectionUrl, principal);

  yield* admin.withAdmin({
    target: props.target,
    use: (session) =>
      session.transaction(
        Effect.gen(function* () {
          const before = yield* observe(session, principal);
          const assessment = assess(props.policy, recorded, before);
          const blocking = blockingOf(assessment.findings);

          if (blocking.length > 0 || assessment.owner === null) {
            return yield* GrantConflict.make({ findings: describeFindings(blocking) });
          }

          yield* actAsOwner(session, assessment.owner);

          for (const grant of assessment.revoke) {
            yield* session.rows(`revoke ${grantKey(grant)}`, statement("revoke", grant, principal));
          }

          for (const grant of assessment.grant) {
            yield* session.rows(`grant ${grantKey(grant)}`, statement("grant", grant, principal));
          }

          const after = yield* observe(session, principal);
          const remaining = describeFindings(assess(props.policy, desired, after).findings);

          return yield* remaining.length === 0
            ? Effect.void
            : Effect.fail(GrantVerificationFailed.make({ stage: "in-transaction", findings: remaining }));
        }),
      ),
  });

  const verified = yield* verifyGrants(
    { connectionUrl: props.role.connectionUrl, principal },
    props.policy,
    desired,
  ).pipe(
    Effect.catchTag("AuthRuntimeGrants.VerificationFailed", (failure) =>
      Effect.fail(GrantVerificationFailed.make({ stage: "post-commit", findings: failure.findings })),
    ),
  );

  return {
    roleId: props.role.id,
    principal,
    target: props.target,
    managed: desired,
    drift: [],
    serverVersion: verified.serverVersion,
    publicBaseline: publicBaselineOf(verified),
    origin: props.role.origin,
    pooledOrigin: props.role.pooledOrigin,
  } satisfies AuthRuntimeGrantsAttributes;
});

const revokeManaged = Effect.fnUntraced(function* (
  admin: GrantAdminConnectionService,
  output: AuthRuntimeGrantsAttributes,
) {
  yield* admin.withAdmin({
    target: output.target,
    use: (session) =>
      session.transaction(
        Effect.gen(function* () {
          const before = yield* observe(session, output.principal);

          const owner = Function.pipe(
            Array.findFirst(before.inventory, ({ relation }) =>
              Array.some(output.managed, (grant) => grant.relation === relation),
            ),
            Option.map((row) => row.owner),
            Option.getOrUndefined,
          );

          if (!before.principal.visible || owner === undefined) {
            return [];
          }

          const held = new Set(
            Function.pipe(
              before.grants,
              Array.filter((row) => row.grantor === owner),
              Array.map((row) => `${row.relation}/${row.privilege}`),
            ),
          );

          const revocable = Array.filter(output.managed, (grant) => held.has(grantKey(grant)));

          yield* actAsOwner(session, owner);

          for (const grant of revocable) {
            yield* session.rows(`revoke ${grantKey(grant)}`, statement("revoke", grant, output.principal));
          }

          const after = yield* observe(session, output.principal);
          const recorded = new Set(Array.map(output.managed, grantKey));

          const left = Function.pipe(
            after.grants,
            Array.map((row) => `${row.relation}/${row.privilege}`),
            Array.filter((entry) => recorded.has(entry)),
          );

          return yield* left.length === 0
            ? Effect.succeed(revocable)
            : Effect.fail(
                GrantVerificationFailed.make({
                  stage: "in-transaction",
                  findings: Array.map(left, (entry) => `StillGranted:${entry}`),
                }),
              );
        }),
      ),
  });
});

const readGrants = Effect.fnUntraced(function* (
  admin: GrantAdminConnectionService,
  props: AuthRuntimeGrantsProps,
  output: AuthRuntimeGrantsAttributes | undefined,
) {
  const principal = yield* admin
    .principalOf({ target: props.target, roleId: props.role.id })
    .pipe(Effect.catchTag("AuthRuntimeGrants.TargetMissing", () => Effect.void));

  if (principal === undefined) {
    return undefined;
  }

  const observation = yield* observeAs("read as runtime login", props.role.connectionUrl, principal);
  const findings = describeFindings(assess(props.policy, output?.managed ?? [], observation).findings);

  const observed = {
    roleId: props.role.id,
    principal,
    target: props.target,
    managed: output?.managed ?? [],
    drift: findings,
    serverVersion: observation.serverVersion,
    publicBaseline: publicBaselineOf(observation),
    origin: props.role.origin,
    pooledOrigin: props.role.pooledOrigin,
  } satisfies AuthRuntimeGrantsAttributes;

  if (output !== undefined) {
    return observed;
  }

  return observation.grants.length === 0 ? undefined : Unowned(observed);
});

const RoleId = Schema.Struct({ role: Schema.Struct({ id: Schema.String }) });

const resolvedRoleId = (news: Input<AuthRuntimeGrantsProps>) =>
  Option.getOrUndefined(Option.map(Schema.decodeUnknownOption(RoleId)(news), ({ role }) => role.id));

// Owner-operated recovery after a refused deploy. It revokes exactly the listed grants, each of which must still be a
// grant to this principal from the tables' owner that the policy does not record as managed: what a refused deploy
// reports as `Unattributed`. Any other entry refuses the whole request and nothing changes; it never touches a grant
// it was not given.
export const releaseUnattributed = Effect.fn("AuthRuntimeGrants.releaseUnattributed")(function* (request: {
  readonly target: BranchTarget;
  readonly roleId: string;
  readonly policy: AuthGrantPolicy;
  readonly managed: ReadonlyArray<Grant>;
  readonly grants: ReadonlyArray<Grant>;
}) {
  const admin = yield* GrantAdminConnection;
  const principal = yield* admin.principalOf({ target: request.target, roleId: request.roleId });

  return yield* admin.withAdmin({
    target: request.target,
    use: (session) =>
      session.transaction(
        Effect.gen(function* () {
          const before = yield* observe(session, principal);
          const assessment = assess(request.policy, request.managed, before);

          const unattributed = new Set(
            Array.flatMap(assessment.findings, (finding) =>
              GrantFinding.$is("Unattributed")(finding) ? finding.grants : [],
            ),
          );

          const unknown = Function.pipe(
            request.grants,
            Array.map(grantKey),
            Array.filter((key) => !unattributed.has(key)),
          );

          if (request.grants.length === 0 || unknown.length > 0 || assessment.owner === null) {
            return yield* GrantConflict.make({ findings: Array.map(unknown, (key) => `NotUnattributed:${key}`) });
          }

          yield* actAsOwner(session, assessment.owner);

          for (const grant of request.grants) {
            yield* session.rows(`release ${grantKey(grant)}`, statement("revoke", grant, principal));
          }

          const after = yield* observe(session, principal);
          const held = new Set(Array.map(after.grants, (row) => `${row.relation}/${row.privilege}`));

          const left = Function.pipe(
            request.grants,
            Array.map(grantKey),
            Array.filter((key) => held.has(key)),
          );

          return yield* left.length === 0
            ? Effect.succeed(request.grants)
            : Effect.fail(
                GrantVerificationFailed.make({
                  stage: "in-transaction",
                  findings: Array.map(left, (key) => `StillGranted:${key}`),
                }),
              );
        }),
      ),
  });
});

export const AuthRuntimeGrantsProvider = Provider.effect(
  AuthRuntimeGrants,
  Effect.gen(function* () {
    const admin = yield* GrantAdminConnection;

    return {
      stables: ["roleId", "principal"],

      // A new login is a new principal: replace, so the old generation's grants are revoked only after its
      // consumers move. `PostgresRole` keeps `id` stable across updates (`stables: ["id"]` in
      // `@alchemy.run/planetscale` `Postgres/PostgresRole.ts:195`), so an ID still unresolved at plan time belongs
      // to a login being created or replaced.
      diff: ({ news, olds }) =>
        Effect.sync(() => (resolvedRoleId(news) === olds.role.id ? undefined : ({ action: "replace" } as const))),

      reconcile: ({ news, output }) => reconcileGrants(admin, news, output),

      read: ({ olds, output }) => readGrants(admin, olds, output),

      delete: ({ output }) => revokeManaged(admin, output),
    };
  }),
);
