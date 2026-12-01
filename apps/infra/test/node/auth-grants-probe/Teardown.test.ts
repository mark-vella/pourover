/* oxlint-disable effecttsgo/missed-pipeable-opportunity -- `assert(Exit.isFailure(exit))` narrows the Exit for the
   `exit.cause` read after it, and the pipe form `exit.pipe(Exit.isFailure, assert)` drops that assertion signature. */
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { assert, describe, expect, it } from "@effect/vitest";

import {
  type BranchTarget,
  type LedgerEntry,
  ProbeApiFailed,
  ProbeObservationTimedOut,
} from "../../auth-grants-probe/Roles.ts";
import {
  ApiFailedRecord,
  FixtureKept,
  ObservationTimedOutRecord,
  Orphaned,
  type SetupOutcome,
  Unclassified,
  recordSetup,
  retention,
  teardown,
} from "../../auth-grants-probe/Teardown.ts";

const target: BranchTarget = { organization: "synthetic-org", database: "synthetic-probe-db", branch: "main" };

const database = "ProbeDatabase";

class FixtureSetupFailed extends Schema.TaggedError<FixtureSetupFailed, { readonly brand: unique symbol }>()(
  "FixtureSetupFailed",
  { step: Schema.String },
) {}

type Admin = { readonly label: string; readonly id: string };

const created = ({ label, id }: Admin): LedgerEntry => ({
  label,
  id,
  expiresAt: "2026-11-02T00:10:00Z",
  status: "created",
});

const Observation = Schema.fromJsonString(
  Schema.Struct({ at: Schema.String, message: Schema.String, details: Schema.String }),
);

const decodeObservation = Schema.decodeEffect(Observation);

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const decodeOutcome = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ outcome: Schema.optional(Schema.Unknown) })),
);

const recordingFileSystem = (lines: Ref.Ref<ReadonlyArray<string>>, writes: "succeed" | "fail") =>
  FileSystem.makeNoop({
    makeDirectory: () => Effect.void,
    writeFileString: (path, data) =>
      writes === "fail"
        ? Effect.fail(
            PlatformError.badArgument({
              module: "FileSystem",
              method: "writeFileString",
              description: `synthetic write failure for ${path}`,
            }),
          )
        : Ref.update(lines, (all) => [...all, data]),
  });

const syntheticCloud = Effect.gen(function* () {
  const state = yield* Ref.make<ReadonlyArray<string>>([]);
  const lines = yield* Ref.make<ReadonlyArray<string>>([]);
  const ledger = yield* Ref.make<ReadonlyArray<LedgerEntry>>([]);

  const reclaim = <E>(cleanupAdmin: (entry: LedgerEntry) => Effect.Effect<"NotFound", E>) => ({
    cleanupAdmin: (_target: BranchTarget, entry: LedgerEntry) => cleanupAdmin(entry),
    destroyFixture: Ref.set(state, []),
    awaitDatabaseAbsence: () =>
      Ref.get(state).pipe(
        Effect.flatMap((resources) =>
          resources.includes(database)
            ? Effect.fail(
                ProbeObservationTimedOut.make({
                  observation: "PlanetScale database absence",
                  subject: target.database,
                  deadline: "600 seconds",
                  lastSeen: "ready",
                }),
              )
            : Effect.succeed("NotFound" as const),
        ),
      ),
  });

  const removeRole = (entry: LedgerEntry) =>
    Ref.update(state, (resources) => Array.filter(resources, (id) => id !== entry.id)).pipe(
      Effect.as("NotFound" as const),
    );

  const messages = Ref.get(lines).pipe(
    Effect.flatMap((all) => Effect.forEach(all, (line) => decodeObservation(String.trimEnd(line)), { concurrency: 1 })),
  );

  return { state, lines, ledger, reclaim, removeRole, messages };
});

const succeededSetup = Option.some(Exit.succeed(target));

describe("grant probe teardown", () => {
  it.layer(Path.layer)((withPath) => {
    withPath.effect(
      "destroys a fixture whose setup failed after recording its database, and keeps the setup failure",
      () =>
        Effect.gen(function* () {
          const { state, lines, ledger, reclaim, removeRole, messages } = yield* syntheticCloud;

          const setup: SetupOutcome<{ readonly target: BranchTarget }, FixtureSetupFailed> = yield* Ref.make(
            Option.none<Exit.Exit<{ readonly target: BranchTarget }, FixtureSetupFailed>>(),
          );

          const failingSetup = Ref.update(state, (resources) => [...resources, database]).pipe(
            Effect.andThen(Effect.fail(FixtureSetupFailed.make({ step: "migrations" }))),
          );

          const setupExit = yield* failingSetup.pipe(recordSetup(setup), Effect.exit);
          const recordedBeforeTeardown = yield* Ref.get(state);
          const outcome = yield* Ref.get(setup);

          const torn = yield* teardown(
            Option.map(
              outcome,
              Exit.map(({ target: deployed }) => deployed),
            ),
            "destroy",
            ledger,
            reclaim(removeRole),
          ).pipe(Effect.flip, Effect.provideService(FileSystem.FileSystem, recordingFileSystem(lines, "succeed")));

          const remaining = yield* Ref.get(state);
          const written = yield* messages;

          assert(Exit.isFailure(setupExit));
          expect(Cause.squash(setupExit.cause)).toStrictEqual(FixtureSetupFailed.make({ step: "migrations" }));
          expect(recordedBeforeTeardown).toStrictEqual([database]);
          expect(remaining).toStrictEqual([]);
          expect(torn.failures).toStrictEqual([
            { step: "setup", failure: Unclassified.make({ kind: "Fail", tag: "FixtureSetupFailed" }) },
          ]);
          expect(Array.map(written, ({ message }) => message)).toStrictEqual([
            "fixture database absence not observed",
            "temporary administrator ledger",
            "teardown failures",
          ]);
        }),
    );

    withPath.effect("still reclaims every administrator and the fixture when the evidence file cannot be written", () =>
      Effect.gen(function* () {
        const { state, lines, ledger, reclaim, removeRole } = yield* syntheticCloud;

        const admins = [
          { label: "T1", id: "role-t1" },
          { label: "T2", id: "role-t2" },
        ];

        yield* Ref.set(state, [database, ...Array.map(admins, ({ id }) => id)]);
        yield* Ref.set(ledger, Array.map(admins, created));

        const torn = yield* teardown(succeededSetup, "destroy", ledger, reclaim(removeRole)).pipe(
          Effect.flip,
          Effect.provideService(FileSystem.FileSystem, recordingFileSystem(lines, "fail")),
        );

        const remaining = yield* Ref.get(state);
        const entries = yield* Ref.get(ledger);
        const unwritable = Unclassified.make({ kind: "Fail", tag: "PlatformError" });

        expect(remaining).toStrictEqual([]);
        expect(Array.map(entries, ({ id, status }) => ({ id, status }))).toStrictEqual([
          { id: "role-t1", status: "verifiedAbsent" },
          { id: "role-t2", status: "verifiedAbsent" },
        ]);
        expect(torn.failures).toStrictEqual([
          { step: "observe cleanup of unverified temporary administrator", failure: unwritable },
          { step: "observe cleanup of unverified temporary administrator", failure: unwritable },
          { step: "observe fixture database absence", failure: unwritable },
          { step: "observe temporary administrator ledger", failure: unwritable },
          { step: "observe teardown failures", failure: unwritable },
        ]);
      }),
    );

    withPath.effect("continues past failed deletions and keeps each one's safe typed reason", () =>
      Effect.gen(function* () {
        const { state, lines, ledger, reclaim, removeRole, messages } = yield* syntheticCloud;

        const admins = [
          { label: "T1", id: "role-t1" },
          { label: "T2", id: "role-t2" },
          { label: "T3", id: "role-t3" },
          { label: "T4", id: "role-t4" },
        ];

        const refused = ProbeApiFailed.make({ operation: "deleteRole", subject: "role-t1", tag: "Forbidden" });

        const lingering = ProbeObservationTimedOut.make({
          observation: "PlanetScale API role absence",
          subject: "role-t2",
          deadline: "300 seconds",
          lastSeen: "deleted_at=2026-11-02T00:01:00Z dropped_at=null drop_failed=null",
        });

        const secretBearing = "connect postgresql://admin:hunter2@db.example/probe failed";

        const cleanupAdmin = (
          entry: LedgerEntry,
        ): Effect.Effect<"NotFound", ProbeApiFailed | ProbeObservationTimedOut> => {
          switch (entry.id) {
            case "role-t1":
              return Effect.fail(refused);
            case "role-t2":
              return Effect.fail(lingering);
            case "role-t3":
              return Effect.die(new Error(secretBearing));
            default:
              return removeRole(entry);
          }
        };

        yield* Ref.set(state, [database, ...Array.map(admins, ({ id }) => id)]);
        yield* Ref.set(ledger, Array.map(admins, created));

        const torn = yield* teardown(succeededSetup, "destroy", ledger, reclaim(cleanupAdmin)).pipe(
          Effect.flip,
          Effect.provideService(FileSystem.FileSystem, recordingFileSystem(lines, "succeed")),
        );

        const remaining = yield* Ref.get(state);
        const entries = yield* Ref.get(ledger);
        const written = yield* messages;
        const raw = yield* Ref.get(lines);

        const cleanups = Array.filter(
          written,
          ({ message }) => message === "cleanup of unverified temporary administrator",
        );

        const cleanupOutcomes = yield* Effect.forEach(
          cleanups,
          ({ details }) => decodeOutcome(details).pipe(Effect.map(({ outcome }) => outcome)),
          { concurrency: 1 },
        );

        const serializedTeardown = yield* encodeJson(torn);

        expect(remaining).toStrictEqual([]);
        expect(Array.map(entries, ({ id, status }) => ({ id, status }))).toStrictEqual([
          { id: "role-t1", status: "created" },
          { id: "role-t2", status: "created" },
          { id: "role-t3", status: "created" },
          { id: "role-t4", status: "verifiedAbsent" },
        ]);
        expect(torn.failures).toStrictEqual([
          {
            step: "cleanup T1",
            failure: ApiFailedRecord.make({ operation: "deleteRole", subject: "role-t1", tag: "Forbidden" }),
          },
          {
            step: "cleanup T2",
            failure: ObservationTimedOutRecord.make({
              observation: "PlanetScale API role absence",
              subject: "role-t2",
              deadline: "300 seconds",
              lastSeen: "deleted_at=2026-11-02T00:01:00Z dropped_at=null drop_failed=null",
            }),
          },
          { step: "cleanup T3", failure: Unclassified.make({ kind: "Die", tag: "Error" }) },
          {
            step: "temporary administrator ledger",
            failure: Orphaned.make({ ids: ["role-t1", "role-t2", "role-t3"] }),
          },
        ]);
        expect(cleanupOutcomes).toStrictEqual([
          torn.failures[0]?.failure,
          torn.failures[1]?.failure,
          torn.failures[2]?.failure,
          "NotFound",
        ]);
        expect(Array.join(raw, "")).not.toContain("hunter2");
        expect(serializedTeardown).not.toContain("hunter2");
      }),
    );

    withPath.effect("keeps the fixture under NO_DESTROY and fails rather than passing", () =>
      Effect.gen(function* () {
        const { state, lines, ledger, reclaim, removeRole, messages } = yield* syntheticCloud;

        yield* Ref.set(state, [database]);

        const torn = yield* teardown(succeededSetup, "keep", ledger, reclaim(removeRole)).pipe(
          Effect.flip,
          Effect.provideService(FileSystem.FileSystem, recordingFileSystem(lines, "succeed")),
        );

        const remaining = yield* Ref.get(state);
        const written = yield* messages;

        expect(remaining).toStrictEqual([database]);
        expect(torn.failures).toStrictEqual([{ step: "retention", failure: FixtureKept.make({}) }]);
        expect(Array.map(written, ({ message }) => message)).toStrictEqual([
          "fixture kept by NO_DESTROY",
          "temporary administrator ledger",
          "teardown failures",
        ]);
      }),
    );

    withPath.effect(
      "passes after a successful setup once every administrator and the database are observed absent",
      () =>
        Effect.gen(function* () {
          const { state, lines, ledger, reclaim, removeRole, messages } = yield* syntheticCloud;

          yield* Ref.set(state, [database, "role-t1"]);
          yield* Ref.set(ledger, [created({ label: "T1", id: "role-t1" })]);

          yield* teardown(succeededSetup, "destroy", ledger, reclaim(removeRole)).pipe(
            Effect.provideService(FileSystem.FileSystem, recordingFileSystem(lines, "succeed")),
          );

          const remaining = yield* Ref.get(state);
          const written = yield* messages;

          const outcomes = yield* Effect.forEach(
            written,
            ({ message, details }) => decodeOutcome(details).pipe(Effect.map(({ outcome }) => [message, outcome])),
            { concurrency: 1 },
          );

          expect(remaining).toStrictEqual([]);
          expect(outcomes).toStrictEqual([
            ["cleanup of unverified temporary administrator", "NotFound"],
            ["fixture database absence", "NotFound"],
            ["temporary administrator ledger", undefined],
          ]);
        }),
    );
  });

  it.effect("destroys unless NO_DESTROY is set", () =>
    Effect.gen(function* () {
      const unset = yield* retention.pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown({})),
      );

      const set = yield* retention.pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown({ NO_DESTROY: "1" })),
      );

      expect({ unset, set }).toStrictEqual({ unset: "destroy", set: "keep" });
    }),
  );
});
