import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as Planetscale from "@distilled.cloud/planetscale";

export type BranchTarget = { readonly organization: string; readonly database: string; readonly branch: string };

export class ProbeApiFailed extends Schema.TaggedError<ProbeApiFailed, { readonly brand: unique symbol }>()(
  "GrantsProbe.ApiFailed",
  {
    operation: Schema.String,
    subject: Schema.String,
    tag: Schema.String,
  },
) {}

export class ProbeObservationTimedOut extends Schema.TaggedError<
  ProbeObservationTimedOut,
  { readonly brand: unique symbol }
>()("GrantsProbe.ObservationTimedOut", {
  observation: Schema.String,
  subject: Schema.String,
  deadline: Schema.String,
  lastSeen: Schema.String,
}) {}

// oxlint-disable-next-line anti-slop-effect/no-manual-tagged-type -- generic over the unrelated error unions of two @distilled.cloud/planetscale operations (getRole, getDatabase); it reads only their tag
const failedAs = (operation: string, subject: string) => (error: { readonly _tag: string }) =>
  ProbeApiFailed.make({ operation, subject, tag: error._tag });

export type ApiRole = {
  readonly id: string;
  readonly name: string;
  readonly username: string;
  readonly baseUsername: string;
  readonly inheritedRoles: ReadonlyArray<string>;
  readonly expiresAt: string | null;
  readonly deletedAt: string | null;
  readonly droppedAt: string | null;
  readonly dropFailed: string | null;
};

const toApiRole = (role: Planetscale.PostgresRole): ApiRole => ({
  id: role.id,
  name: role.name,
  username: role.username,
  baseUsername: role.base_username,
  inheritedRoles: role.inherited_roles,
  expiresAt: role.expires_at,
  deletedAt: role.deleted_at,
  droppedAt: role.dropped_at,
  dropFailed: role.drop_failed,
});

export const getRole = Effect.fn("GrantsProbe.getRole")(function* (target: BranchTarget, id: string) {
  return yield* Planetscale.getRole({ ...target, id }).pipe(
    Effect.map((role) => Option.some(toApiRole(role))),
    Effect.catchTag("NotFound", () => Effect.succeed(Option.none<ApiRole>())),
    Effect.mapError(failedAs("getRole", id)),
  );
});

export type RoleAbsence = "NotFound" | "Dropped";

const describeRole = (role: Option.Option<ApiRole>) =>
  Option.match(role, {
    onNone: () => "NotFound",
    onSome: ({ deletedAt, droppedAt, dropFailed }) =>
      `deleted_at=${deletedAt ?? "null"} dropped_at=${droppedAt ?? "null"} drop_failed=${dropFailed ?? "null"}`,
  });

class StillPresent extends Schema.TaggedError<StillPresent, { readonly brand: unique symbol }>()(
  "GrantsProbe.StillPresent",
  {
    lastSeen: Schema.String,
  },
) {}

export const pollUntil = Effect.fnUntraced(function* <A, B, E, R>(
  observation: string,
  subject: string,
  deadline: "120 seconds" | "300 seconds" | "600 seconds",
  observe: Effect.Effect<A, E, R>,
  settled: (value: A) => Option.Option<B>,
  describe: (value: A) => string,
) {
  const lastSeen = yield* Ref.make("not observed");
  const timedOut = (seen: string) => ProbeObservationTimedOut.make({ observation, subject, deadline, lastSeen: seen });

  return yield* observe.pipe(
    Effect.tap((value) => Ref.set(lastSeen, describe(value))),
    Effect.flatMap((value) =>
      Effect.fromOption(settled(value)).pipe(Effect.mapError(() => StillPresent.make({ lastSeen: describe(value) }))),
    ),
    Effect.retry({
      schedule: Schedule.spaced("3 seconds"),
      while: (error) => Schema.is(StillPresent)(error),
    }),
    Effect.timeoutOrElse({
      duration: deadline,
      orElse: () => Ref.get(lastSeen).pipe(Effect.flatMap((seen) => Effect.fail(timedOut(seen)))),
    }),
    Effect.catchIf(Schema.is(StillPresent), (still) => Effect.fail(timedOut(still.lastSeen))),
  );
});

export const awaitApiAbsence = Effect.fn("GrantsProbe.awaitApiAbsence")(function* (target: BranchTarget, id: string) {
  return yield* pollUntil(
    "PlanetScale API role absence",
    id,
    "300 seconds",
    getRole(target, id),
    (role): Option.Option<RoleAbsence> =>
      Option.match(role, {
        onNone: () => Option.some("NotFound"),
        onSome: ({ droppedAt, dropFailed }) =>
          droppedAt !== null && dropFailed === null ? Option.some("Dropped") : Option.none(),
      }),
    describeRole,
  );
});

export type LedgerEntry = {
  readonly label: string;
  readonly id: string;
  readonly expiresAt: string | null;
  readonly status: "created" | "deleteRequested" | "verifiedAbsent";
};

export type Ledger = Ref.Ref<ReadonlyArray<LedgerEntry>>;

const record = (ledger: Ledger, entry: LedgerEntry) =>
  Ref.update(ledger, (entries) => [...Array.filter(entries, ({ id }) => id !== entry.id), entry]);

export const markVerifiedAbsent = (ledger: Ledger, admin: Pick<LedgerEntry, "label" | "id" | "expiresAt">) =>
  record(ledger, { label: admin.label, id: admin.id, expiresAt: admin.expiresAt, status: "verifiedAbsent" });

const getDatabase = Effect.fn("GrantsProbe.getDatabase")(function* (organization: string, database: string) {
  return yield* Planetscale.getDatabase({ organization, database }).pipe(
    Effect.map((live) => Option.some(live.state)),
    Effect.catchTag("NotFound", () => Effect.succeed(Option.none<string>())),
    Effect.mapError(failedAs("getDatabase", database)),
  );
});

export const awaitDatabaseAbsence = Effect.fn("GrantsProbe.awaitDatabaseAbsence")(function* (
  organization: string,
  database: string,
) {
  return yield* pollUntil(
    "PlanetScale database absence",
    database,
    "600 seconds",
    getDatabase(organization, database),
    (state) => (Option.isNone(state) ? Option.some("NotFound" as const) : Option.none()),
    (state) => Option.getOrElse(state, () => "NotFound"),
  );
});
