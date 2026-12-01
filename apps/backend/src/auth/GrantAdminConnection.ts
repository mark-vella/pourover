import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as Planetscale from "@distilled.cloud/planetscale";
import type { Credentials } from "@distilled.cloud/planetscale/Credentials";

import { type GrantSession, type GrantSqlFailed, withSession } from "./GrantSql.ts";

type OpenSession = <A, E, R>(
  step: string,
  connectionUrl: Redacted.Redacted,
  use: (session: GrantSession) => Effect.Effect<A, E, R>,
) => Effect.Effect<A, E | GrantSqlFailed, R>;

export const BranchTarget = Schema.Struct({
  organization: Schema.String,
  database: Schema.String,
  branch: Schema.String,
});

export type BranchTarget = typeof BranchTarget.Type;

export class GrantTargetMissing extends Schema.TaggedError<GrantTargetMissing, { readonly brand: unique symbol }>()(
  "AuthRuntimeGrants.TargetMissing",
  {
    roleId: Schema.String,
    reason: Schema.String,
  },
) {}

// @public -- the failure contract of `withAdmin`; deploy callers match its tag.
export class GrantAdminFailed extends Schema.TaggedError<GrantAdminFailed, { readonly brand: unique symbol }>()(
  "AuthRuntimeGrants.AdminFailed",
  {
    operation: Schema.String,
    tag: Schema.String,
  },
) {}

// The work's own failure stays beside this one in the same cause.
// @public -- the failure contract of `withAdmin`; deploy callers match its tag.
export class GrantCleanupFailed extends Schema.TaggedError<GrantCleanupFailed, { readonly brand: unique symbol }>()(
  "AuthRuntimeGrants.CleanupFailed",
  {
    adminId: Schema.String,
    expiresAt: Schema.NullOr(Schema.String),
    observation: Schema.String,
  },
) {}

export type GrantAdminConnectionService = {
  // The SQL principal PlanetScale assigned the login: the API's base username, which `current_user` must match.
  readonly principalOf: (input: {
    readonly target: BranchTarget;
    readonly roleId: string;
  }) => Effect.Effect<string, GrantTargetMissing | GrantAdminFailed>;
  // Runs `use` with a session of a short-lived administrator, closes that session, deletes the administrator and
  // waits until the API reports it absent. That report is all this observes: it does not show that sessions ended or
  // that the old password is refused. A close or a deletion it cannot confirm fails, even when `use` succeeded.
  readonly withAdmin: <A, E, R>(input: {
    readonly target: BranchTarget;
    readonly use: (session: GrantSession) => Effect.Effect<A, E, R>;
  }) => Effect.Effect<A, E | GrantAdminFailed | GrantCleanupFailed | GrantSqlFailed, R>;
};

export class GrantAdminConnection extends Context.Service<GrantAdminConnection, GrantAdminConnectionService>()(
  "@pourover/backend/auth/GrantAdminConnection",
  {
    make: Effect.fnUntraced(function* (openSession: OpenSession) {
      const context = yield* Effect.context<Credentials | HttpClient.HttpClient>();

      return makePlanetscale(context, openSession);
    }),
  },
) {
  static readonly planetscaleWith = (openSession: OpenSession) => Layer.effect(this, this.make(openSession));

  static readonly planetscale = this.planetscaleWith(withSession);
}

const adminTtlSeconds = 600;

type RoleApiError =
  | Planetscale.Services.planetscale.CreateRoleError
  | Planetscale.Services.planetscale.DeleteRoleError
  | Planetscale.Services.planetscale.GetRoleError;

const failed = (operation: string) => (error: RoleApiError) => GrantAdminFailed.make({ operation, tag: error._tag });

const makePlanetscale = (
  context: Context.Context<Credentials | HttpClient.HttpClient>,
  openSession: OpenSession,
): GrantAdminConnectionService => {
  const api = <A, E>(effect: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>) =>
    Effect.provideContext(effect, context);

  const principalOf = ({ target, roleId }: { readonly target: BranchTarget; readonly roleId: string }) =>
    api(Planetscale.getRole({ ...target, id: roleId })).pipe(
      Effect.withSpan("GrantAdminConnection.getRole"),
      Effect.catchTag("NotFound", () => Effect.fail(GrantTargetMissing.make({ roleId, reason: "role not found" }))),
      Effect.mapError((error) => (Schema.is(GrantTargetMissing)(error) ? error : failed("getRole")(error))),
      Effect.filterOrFail(
        (role) => role.deleted_at === null && role.dropped_at === null,
        () => GrantTargetMissing.make({ roleId, reason: "role deleted" }),
      ),
      Effect.map((role) => role.base_username),
      Effect.withSpan("GrantAdminConnection.principalOf"),
    );

  const awaitAbsent = (target: BranchTarget, id: string) =>
    api(Planetscale.getRole({ ...target, id })).pipe(
      Effect.map((role) => (role.dropped_at !== null && role.drop_failed === null ? "dropped" : "present")),
      Effect.catchTag("NotFound", () => Effect.succeed("not found")),
      Effect.mapError(failed("getRole")),
      Effect.withSpan("GrantAdminConnection.observeAbsence"),
      Effect.repeat({ schedule: Schedule.spaced("3 seconds"), until: (seen) => seen !== "present", times: 40 }),
      Effect.withSpan("GrantAdminConnection.awaitAbsent"),
    );

  const withAdmin = <A, E, R>({
    target,
    use,
  }: {
    readonly target: BranchTarget;
    readonly use: (session: GrantSession) => Effect.Effect<A, E, R>;
  }) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const created = yield* api(
          Planetscale.createRole({ ...target, ttl: adminTtlSeconds, inherited_roles: ["postgres"] }),
        ).pipe(Effect.mapError(failed("createRole")), Effect.withSpan("GrantAdminConnection.createRole"));

        yield* Effect.logInfo("grant administrator created").pipe(
          Effect.annotateLogs({ adminId: created.id, expiresAt: created.expires_at ?? "none" }),
        );

        const password = created.password;

        const used = yield* Effect.exit(
          restore(
            Effect.gen(function* () {
              if (password === null) {
                return yield* GrantAdminFailed.make({ operation: "createRole", tag: "PasswordMissing" });
              }

              const plainPassword = Redacted.value(password);

              const url = Redacted.make(
                `postgresql://${encodeURIComponent(created.username)}:${encodeURIComponent(plainPassword)}@${created.access_host_url}:5432/${created.database_name}`,
              );

              return yield* openSession("grant administrator", url, use);
            }),
          ),
        );

        const cleanup = yield* Effect.exit(
          Planetscale.deleteRole({ ...target, id: created.id, successor: "postgres" }).pipe(
            api,
            Effect.catchTag("NotFound", () => Effect.void),
            Effect.mapError(failed("deleteRole")),
            Effect.withSpan("GrantAdminConnection.deleteRole"),
            Effect.andThen(awaitAbsent(target, created.id)),
            Effect.filterOrFail(
              (seen) => seen !== "present",
              () => GrantAdminFailed.make({ operation: "awaitAbsent", tag: "StillPresent" }),
            ),
          ),
        );

        if (Exit.isFailure(cleanup)) {
          const failure = GrantCleanupFailed.make({
            adminId: created.id,
            expiresAt: created.expires_at,
            observation: Option.getOrElse(
              Option.map(Exit.findErrorOption(cleanup), (error) => `${error.operation}:${error.tag}`),
              () => "Defect",
            ),
          });

          yield* Effect.logError("grant administrator cleanup unproven").pipe(
            Effect.annotateLogs({
              adminId: failure.adminId,
              expiresAt: failure.expiresAt ?? "none",
              observation: failure.observation,
            }),
          );

          return yield* Exit.isFailure(used)
            ? Effect.failCause(Cause.combine(used.cause, Cause.fail(failure)))
            : Effect.fail(failure);
        }

        yield* Effect.logInfo("grant administrator removed").pipe(
          Effect.annotateLogs({ adminId: created.id, observation: cleanup.value }),
        );

        return yield* used;
      }),
    ).pipe(Effect.withSpan("GrantAdminConnection.withAdmin"));

  return { principalOf, withAdmin } satisfies GrantAdminConnectionService;
};
