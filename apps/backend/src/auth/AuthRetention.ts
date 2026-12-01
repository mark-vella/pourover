import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { logRedactedCause } from "@pourover/auth/AuthLogger";

import type { AuthRetentionPeriods } from "./RetentionPeriods.ts";

type ExpiringModel = "session" | "verification";

type ExpiredRows = {
  readonly model: ExpiringModel;
  readonly where: [{ readonly field: "expiresAt"; readonly operator: "lt"; readonly value: Date }];
};

type StillUnverifiedBefore = [
  { readonly field: "emailVerified"; readonly value: false },
  { readonly field: "createdAt"; readonly operator: "lt"; readonly value: Date },
];

type UnverifiedUsersAfter = {
  readonly model: "user";
  readonly where: [...StillUnverifiedBefore, { readonly field: "id"; readonly operator: "gt"; readonly value: string }];
  readonly sortBy: { readonly field: "id"; readonly direction: "asc" };
  readonly limit: number;
  readonly select: ["id"];
  readonly join: { readonly account: true };
};

type UnverifiedUsersIn = {
  readonly model: "user";
  readonly where: [
    { readonly field: "id"; readonly operator: "in"; readonly value: globalThis.Array<string> },
    ...StillUnverifiedBefore,
  ];
};

type RetentionContext = {
  readonly adapter: {
    readonly deleteMany: (query: ExpiredRows | UnverifiedUsersIn) => Promise<number>;
    readonly findMany: (query: UnverifiedUsersAfter) => Promise<ReadonlyArray<unknown>>;
  };
};

export type RetentionAuth<R> = Effect.Effect<{ readonly $context: PromiseLike<RetentionContext> }, never, R>;

class AuthRetentionStageFailed extends Schema.TaggedError<
  AuthRetentionStageFailed,
  { readonly brand: unique symbol }
>()("AuthRetentionStageFailed", {
  stage: Schema.Literals(["context", "session", "verification", "user-read", "user-result", "user-delete"]),
  cause: Schema.Unknown,
}) {}

const failedAt = (stage: AuthRetentionStageFailed["stage"]) => (cause: unknown) =>
  AuthRetentionStageFailed.make({ stage, cause });

const cutoff = (now: DateTime.Utc, period: Duration.Duration) =>
  DateTime.toDateUtc(DateTime.subtractDuration(now, period));

const deleteExpired = (context: RetentionContext, model: ExpiringModel, expiredBefore: Date) =>
  Effect.tryPromise({
    try: () =>
      context.adapter.deleteMany({ model, where: [{ field: "expiresAt", operator: "lt", value: expiredBefore }] }),
    catch: failedAt(model),
  });

const UnverifiedUsers = Schema.Array(
  Schema.Struct({ id: Schema.String, account: Schema.Array(Schema.Struct({ providerId: Schema.String })) }),
);

const decodeUnverifiedUsers = Schema.decodeUnknownEffect(UnverifiedUsers);

const pageSize = 100;

const isSelfSignUp = ({ account }: (typeof UnverifiedUsers.Type)[number]) =>
  Array.some(account, ({ providerId }) => providerId === "credential");

const stillUnverifiedBefore = (createdBefore: Date): StillUnverifiedBefore => [
  { field: "emailVerified", value: false },
  { field: "createdAt", operator: "lt", value: createdBefore },
];

const unverifiedSignUpsAfter = Effect.fnUntraced(function* (
  context: RetentionContext,
  createdBefore: Date,
  after: string,
) {
  const rows = yield* Effect.tryPromise({
    try: () =>
      context.adapter.findMany({
        model: "user",
        where: [...stillUnverifiedBefore(createdBefore), { field: "id", operator: "gt", value: after }],
        sortBy: { field: "id", direction: "asc" },
        limit: pageSize,
        select: ["id"],
        join: { account: true },
      }),
    catch: failedAt("user-read"),
  });

  const users = yield* decodeUnverifiedUsers(rows).pipe(Effect.mapError(failedAt("user-result")));
  const signUps = Array.map(Array.filter(users, isSelfSignUp), ({ id }) => id);
  const next = users.length < pageSize ? Option.none() : Option.map(Array.last(users), ({ id }) => id);

  return [[signUps], next] as const;
});

const deleteStillUnverified = (context: RetentionContext, createdBefore: Date, userIds: globalThis.Array<string>) =>
  Array.isArrayNonEmpty(userIds)
    ? Effect.tryPromise({
        try: () =>
          context.adapter.deleteMany({
            model: "user",
            where: [{ field: "id", operator: "in", value: userIds }, ...stillUnverifiedBefore(createdBefore)],
          }),
        catch: failedAt("user-delete"),
      })
    : Effect.succeed(0);

const deleteUnverifiedSignUps = (context: RetentionContext, createdBefore: Date) =>
  Stream.paginate("", (after: string) => unverifiedSignUpsAfter(context, createdBefore, after)).pipe(
    Stream.mapEffect((userIds) => deleteStillUnverified(context, createdBefore, userIds)),
    Stream.runSum,
  );

const sweep = Effect.fnUntraced(function* <R>(
  auth: RetentionAuth<R>,
  { expiredRowGrace, unverifiedSignUp }: AuthRetentionPeriods,
  now: DateTime.Utc,
) {
  const instance = yield* auth;

  const context = yield* Effect.tryPromise({ try: () => instance.$context, catch: failedAt("context") });

  const deleteExpiredAfterGrace = (model: ExpiringModel) =>
    Option.match(expiredRowGrace, {
      onNone: () => Effect.succeed(0),
      onSome: (grace) => deleteExpired(context, model, cutoff(now, grace)),
    });

  const sessions = yield* deleteExpiredAfterGrace("session");
  const verification = yield* deleteExpiredAfterGrace("verification");

  const unverified = yield* Option.match(unverifiedSignUp, {
    onNone: () => Effect.succeed(0),
    onSome: (period) => deleteUnverifiedSignUps(context, cutoff(now, period)),
  });

  return { sessions, verification, unverified };
});

const reportRetentionFailure = (stage: AuthRetentionStageFailed["stage"] | "defect", cause: unknown) =>
  logRedactedCause("Auth retention failed", cause).pipe(Effect.annotateLogs({ stage }));

const reportUnexpected = (cause: Cause.Cause<never>) =>
  Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : reportRetentionFailure("defect", Cause.squash(cause));

/**
 * Deletes the auth rows past the owner's `periods` as of `now` and logs their counts. A failure, a defect included, is
 * logged, not returned.
 */
export const runAuthRetention = Effect.fn("runAuthRetention")(
  function* <R>(auth: RetentionAuth<R>, periods: AuthRetentionPeriods, now: DateTime.Utc) {
    const counts = yield* sweep(auth, periods, now);

    yield* Effect.logInfo("Auth retention swept").pipe(Effect.annotateLogs(counts));
  },
  Effect.catchTag("AuthRetentionStageFailed", ({ stage, cause }) => reportRetentionFailure(stage, cause)),
  Effect.catchCause(reportUnexpected),
);
