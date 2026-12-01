import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { observe } from "./observe.ts";
import {
  type BranchTarget,
  type Ledger,
  type LedgerEntry,
  ProbeApiFailed,
  ProbeObservationTimedOut,
  type RoleAbsence,
  markVerifiedAbsent,
} from "./Roles.ts";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export const ApiFailedRecord = Schema.TaggedStruct("GrantsProbe.ApiFailed", {
  operation: Schema.String,
  subject: Schema.String,
  tag: Schema.String,
});

export const ObservationTimedOutRecord = Schema.TaggedStruct("GrantsProbe.ObservationTimedOut", {
  observation: Schema.String,
  subject: Schema.String,
  deadline: Schema.String,
  lastSeen: Schema.String,
});

export const Unclassified = Schema.TaggedStruct("GrantsProbe.Unclassified", {
  kind: Schema.Literals(["Fail", "Die", "Interrupt"]),
  tag: Schema.String,
});

const SetupNotRecorded = Schema.TaggedStruct("GrantsProbe.SetupNotRecorded", {});

export const FixtureKept = Schema.TaggedStruct("GrantsProbe.FixtureKept", {});

export const Orphaned = Schema.TaggedStruct("GrantsProbe.Orphaned", { ids: Schema.Array(Schema.String) });

const SafeFailure = Schema.Union([
  ApiFailedRecord,
  ObservationTimedOutRecord,
  Unclassified,
  SetupNotRecorded,
  FixtureKept,
  Orphaned,
]);

type SafeFailure = typeof SafeFailure.Type;

const StepFailure = Schema.Struct({ step: Schema.String, failure: SafeFailure });

type StepFailure = typeof StepFailure.Type;

export class ProbeTeardownFailed extends Schema.TaggedError<ProbeTeardownFailed, { readonly brand: unique symbol }>()(
  "GrantsProbe.TeardownFailed",
  { failures: Schema.Array(StepFailure) },
) {}

const errorAs = Schema.decodeUnknownOption(Schema.instanceOf(Error));

const tagOf = (tagged: Option.Option<string>, error: Option.Option<Error>) =>
  Option.match(tagged, {
    onSome: (tag) => tag,
    onNone: () => Option.match(error, { onSome: ({ name }) => name, onNone: () => "NonError" }),
  });

const safeFailure = <E>(cause: Cause.Cause<E>): SafeFailure =>
  Option.match(Cause.findErrorOption(cause), {
    onSome: (error) => {
      if (Schema.is(ProbeApiFailed)(error)) {
        return ApiFailedRecord.make({ operation: error.operation, subject: error.subject, tag: error.tag });
      }

      if (Schema.is(ProbeObservationTimedOut)(error)) {
        return ObservationTimedOutRecord.make({
          observation: error.observation,
          subject: error.subject,
          deadline: error.deadline,
          lastSeen: error.lastSeen,
        });
      }

      const tagged =
        Predicate.hasProperty(error, "_tag") && Predicate.isString(error._tag)
          ? Option.some(error._tag)
          : Option.none();

      return Unclassified.make({ kind: "Fail", tag: tagOf(tagged, errorAs(error)) });
    },
    onNone: () =>
      Result.match(Cause.findDefect(cause), {
        onSuccess: (defect): SafeFailure => {
          const tagged =
            Predicate.hasProperty(defect, "_tag") && Predicate.isString(defect._tag)
              ? Option.some(defect._tag)
              : Option.none();

          return Unclassified.make({ kind: "Die", tag: tagOf(tagged, errorAs(defect)) });
        },
        onFailure: (): SafeFailure => Unclassified.make({ kind: "Interrupt", tag: "Interrupt" }),
      }),
  });

export type SetupOutcome<A, E> = Ref.Ref<Option.Option<Exit.Exit<A, E>>>;

export const recordSetup =
  <A, E>(outcome: SetupOutcome<A, E>) =>
  <R>(setup: Effect.Effect<A, E, R>) =>
    setup.pipe(Effect.onExit((exit) => Ref.set(outcome, Option.some(exit))));

export type Retention = "destroy" | "keep";

export const retention = Config.String("NO_DESTROY").pipe(
  Config.withDefault(""),
  Config.map((keep): Retention => (keep === "" ? "destroy" : "keep")),
);

export type Reclaim<ECleanup, RCleanup, EDestroy, RDestroy, EAbsence, RAbsence> = {
  readonly cleanupAdmin: (target: BranchTarget, entry: LedgerEntry) => Effect.Effect<RoleAbsence, ECleanup, RCleanup>;
  readonly destroyFixture: Effect.Effect<void, EDestroy, RDestroy>;
  readonly awaitDatabaseAbsence: (target: BranchTarget) => Effect.Effect<"NotFound", EAbsence, RAbsence>;
};

export const teardown = Effect.fn("GrantsProbe.teardown")(function* <
  ESetup,
  ECleanup,
  RCleanup,
  EDestroy,
  RDestroy,
  EAbsence,
  RAbsence,
>(
  setup: Option.Option<Exit.Exit<BranchTarget, ESetup>>,
  keep: Retention,
  ledger: Ledger,
  reclaim: Reclaim<ECleanup, RCleanup, EDestroy, RDestroy, EAbsence, RAbsence>,
) {
  const failures = yield* Ref.make<ReadonlyArray<StepFailure>>([]);

  const fail = (step: string, failure: SafeFailure) => Ref.update(failures, (all) => [...all, { step, failure }]);

  const attempt = <A, E, R>(step: string, effect: Effect.Effect<A, E, R>) =>
    Effect.exit(effect).pipe(
      Effect.flatMap(
        Exit.match({
          onSuccess: (value): Effect.Effect<Result.Result<A, SafeFailure>> => Effect.succeed(Result.succeed(value)),
          onFailure: (cause): Effect.Effect<Result.Result<A, SafeFailure>> => {
            const failure = safeFailure(cause);

            return fail(step, failure).pipe(Effect.as(Result.fail(failure)));
          },
        }),
      ),
    );

  const record = (message: string, details: string) => attempt(`observe ${message}`, observe(message, details));

  const target = yield* Option.match(setup, {
    onNone: () => fail("setup", SetupNotRecorded.make({})).pipe(Effect.as(Option.none<BranchTarget>())),
    onSome: (exit) => attempt("setup", exit).pipe(Effect.map(Result.getSuccess)),
  });

  const reclaimAdmins = Effect.gen(function* () {
    const entries = yield* Ref.get(ledger);
    const open = Array.filter(entries, ({ status }) => status !== "verifiedAbsent");

    if (Option.isNone(target)) {
      return;
    }

    for (const entry of open) {
      const absence = yield* attempt(`cleanup ${entry.label}`, reclaim.cleanupAdmin(target.value, entry));

      if (Result.isSuccess(absence)) {
        yield* markVerifiedAbsent(ledger, entry);
      }

      const details = yield* Effect.orDie(
        encodeJson({
          label: entry.label,
          id: entry.id,
          expiresAt: entry.expiresAt,
          outcome: Result.merge(absence),
        }),
      );

      yield* record("cleanup of unverified temporary administrator", details);
    }
  });

  const destroyed = yield* Ref.make(false);

  const settle: Effect.Effect<void, never, RDestroy | FileSystem.FileSystem | Path.Path> =
    keep === "keep"
      ? fail("retention", FixtureKept.make({})).pipe(
          Effect.andThen(Ref.get(ledger)),
          Effect.flatMap((entries) => Effect.orDie(encodeJson({ target, ledger: entries }))),
          Effect.flatMap((details) => record("fixture kept by NO_DESTROY", details)),
          Effect.asVoid,
        )
      : attempt("destroy fixture", reclaim.destroyFixture).pipe(
          Effect.flatMap((result) => Ref.set(destroyed, Result.isSuccess(result))),
        );

  yield* reclaimAdmins.pipe(Effect.ensuring(settle));

  const wasDestroyed = yield* Ref.get(destroyed);

  if (wasDestroyed && Option.isSome(target)) {
    const databaseAbsence = yield* attempt("fixture database absence", reclaim.awaitDatabaseAbsence(target.value));

    const details = yield* Effect.orDie(
      encodeJson({ database: target.value.database, outcome: Result.merge(databaseAbsence) }),
    );

    yield* record("fixture database absence", details);
  }

  if (wasDestroyed && Option.isNone(target)) {
    const details = yield* Effect.orDie(
      encodeJson({ reason: "setup recorded no target; the destroy ran from Alchemy state" }),
    );

    yield* record("fixture database absence not observed", details);
  }

  const entries = yield* Ref.get(ledger);
  const orphans = Array.filter(entries, ({ status }) => status !== "verifiedAbsent");

  if (orphans.length > 0) {
    yield* fail("temporary administrator ledger", Orphaned.make({ ids: Array.map(orphans, ({ id }) => id) }));
  }

  const ledgerDetails = yield* Effect.orDie(encodeJson({ entries }));

  yield* record("temporary administrator ledger", ledgerDetails);

  const recorded = yield* Ref.get(failures);

  if (recorded.length > 0) {
    const failureDetails = yield* Effect.orDie(encodeJson({ failures: recorded }));

    yield* record("teardown failures", failureDetails);
  }

  const reported = yield* Ref.get(failures);

  return yield* reported.length === 0 ? Effect.void : Effect.fail(ProbeTeardownFailed.make({ failures: reported }));
});
