import * as Array from "effect/Array";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as String from "effect/String";

import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import { describe, expect, it } from "@effect/vitest";

import { AccountNotWritable, AccountStatus } from "@pourover/onboarding/AccountStatus.external";
import { AccountCaseSeq, type AccountCaseTimings, ErasedThrough } from "@pourover/onboarding/Client/AccountCase";
import { AccountCaseAlert } from "@pourover/onboarding/Client/AccountCaseAlert.external";
import { CaseErasureRequest } from "@pourover/onboarding/Client/CaseStore.external";
import { ClientOnboardingState } from "@pourover/onboarding/Client/ClientOnboardingState";
import { Generation } from "@pourover/onboarding/Client/Generation";
import { ReminderMail } from "@pourover/onboarding/Client/ReminderMail.external";
import { ReminderOffsets } from "@pourover/onboarding/Client/ReminderOffsets";
import { ReappliedErasure, type ReapplyAnswer, ReapplyResult } from "@pourover/onboarding/ClientMaintenanceReapply";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

import { CaseReapply, CaseStoreFromLedger } from "../../src/onboarding/CaseStore.ts";
import { CaseTimings } from "../../src/onboarding/CaseTimings.ts";
import { composeOnboarding } from "../../src/onboarding/composeOnboarding.ts";
import { CaseErasureLedger, CaseErasureLedgerUnavailable } from "../../src/onboarding/ledger/CaseErasureLedger.ts";
import { CookieActorLookup } from "../support/CookieActorLookup.ts";
import {
  forgetRestores,
  observationsOf,
  observedPlatform,
  requestRestore,
  requestSnapshot,
} from "../support/EmulatedRestore.ts";
import { HostClock, layer as inProcessCloudflare } from "../support/InProcessCloudflare.ts";
import { inWorkerEvent } from "../support/inWorkerEvent.ts";

const ledgerWindow = Duration.seconds(60);

const caseTimings: AccountCaseTimings = {
  review: Duration.seconds(4),
  finalNotice: Duration.seconds(8),
  expiry: Duration.seconds(12),
};

/** What one world's adapters recorded or were asked to fail, by user id. */
interface RaisedAlert {
  readonly userId: string;
  readonly stage: string;
  readonly expiresAt: string;
}

interface Fixture {
  readonly alerts: Ref.Ref<ReadonlyArray<RaisedAlert>>;
  readonly authDeletions: Ref.Ref<ReadonlyArray<string>>;
  readonly failNextRecord: Ref.Ref<ReadonlyArray<string>>;
  readonly failedRecords: Ref.Ref<ReadonlyArray<string>>;
}

/**
 * The ledger, which fails a record once when the test asks, and the first record of every `u-led-late` client, so its
 * case stays `Expired` until the CaseErasure policy's callback retries the erase.
 */
const flakyLedger = ({ failNextRecord, failedRecords }: Fixture) =>
  Layer.effect(
    CaseErasureLedger,
    Effect.gen(function* () {
      const real = yield* CaseErasureLedger;

      return CaseErasureLedger.of({
        ...real,
        record: Effect.fnUntraced(function* (erasure) {
          const asked = yield* Ref.get(failNextRecord);
          const failed = yield* Ref.get(failedRecords);

          const fails =
            asked.includes(erasure.userId) ||
            (String.startsWith("u-led-late")(erasure.userId) && !failed.includes(erasure.userId));

          if (!fails) {
            return yield* real.record(erasure);
          }

          yield* Ref.update(failedRecords, Array.append(erasure.userId));
          yield* Ref.update(
            failNextRecord,
            Array.filter((userId) => userId !== erasure.userId),
          );

          return yield* CaseErasureLedgerUnavailable.make({});
        }),
      });
    }),
  ).pipe(Layer.provide(CaseErasureLedger.layerWithRetention(ledgerWindow)));

/**
 * `apps/infra/test/local/case-erasure-ledger/worker.ts`'s composition on the in-process host: the onboarding model under
 * `record`, `CaseStoreFromLedger` and `CaseReapply` over Domain's erasure and the real `CaseErasureLedger` object, and
 * the emulated restore at the same four points.
 */
const world = (fixture: Fixture) => {
  const ledger = flakyLedger(fixture);
  const erasure = Layer.mergeAll(DomainCloudflare.layerErasure, ledger);

  const adapters = Layer.mergeAll(
    CookieActorLookup,
    AccountStatus.toLayer(
      Effect.succeed({
        deleteAuthUser: ({ userId }) => Ref.update(fixture.authDeletions, Array.append(userId)),
        markOnboarded: () => Effect.fail(AccountNotWritable.make({ reason: "missing-user" })),
      }),
    ),
    ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void })),
    ReminderOffsets.layer,
    CaseStoreFromLedger.pipe(Layer.provide(erasure)),
    AccountCaseAlert.toLayer(
      Effect.succeed({
        raise: ({ userId, stage, expiresAt }) =>
          Ref.update(fixture.alerts, Array.append({ userId, stage, expiresAt: DateTime.formatIso(expiresAt) })),
      }),
    ),
  );

  return Layer.mergeAll(
    CaseReapply.layer.pipe(
      Layer.provide(erasure),
      Layer.provideMerge(composeOnboarding("record", caseTimings)),
      Layer.provide(adapters),
    ),
    ledger,
  ).pipe(
    Layer.provideMerge(Layer.succeed(CaseTimings, caseTimings)),
    Layer.provide(
      observedPlatform({
        SaveProfile: "before-profile",
        RequireAccountResolution: "before-case",
        ExpireAccountCase: "before-expiry",
        ConfirmCaseErased: "before-confirm",
      }),
    ),
    Layer.provideMerge(inProcessCloudflare),
  );
};

/** Runs `body` in a world of its own: fresh fixture records, and the emulated restore's records cleared as it ends. */
const inLedgerWorld = Effect.fnUntraced(function* <A, E, R>(body: (fixture: Fixture) => Effect.Effect<A, E, R>) {
  yield* Effect.addFinalizer(() => forgetRestores);
  const alerts = yield* Ref.make<ReadonlyArray<RaisedAlert>>([]);
  const authDeletions = yield* Ref.make<ReadonlyArray<string>>([]);
  const failNextRecord = yield* Ref.make<ReadonlyArray<string>>([]);
  const failedRecords = yield* Ref.make<ReadonlyArray<string>>([]);
  const fixture: Fixture = { alerts, authDeletions, failNextRecord, failedRecords };
  const services = yield* Layer.build(world(fixture));

  return yield* body(fixture).pipe(Effect.provideContext(services));
}, Effect.scoped);

const as = (userId: string) => ({ headers: { cookie: `session=${userId}` } });

const profile = { displayName: "Sam", countryCode: "MT" } as const;

const pollEvery = Duration.millis(500);

/** Reads `read` every 500 ms of virtual time until `done` holds, and dies if it does not within `within`. */
const until = Effect.fnUntraced(function* <A, E, R>(
  read: Effect.Effect<A, E, R>,
  done: (value: A) => boolean,
  within: Duration.Input,
) {
  const clock = yield* HostClock;
  const startedAt = yield* Clock.currentTimeMillis;
  const bound = Duration.fromInputUnsafe(within);
  const deadline = startedAt + Duration.toMillis(bound);

  for (;;) {
    const value = yield* read;

    if (done(value)) {
      return value;
    }

    const now = yield* Clock.currentTimeMillis;

    if (now >= deadline) {
      return yield* Effect.die(new Error(`The awaited reading did not arrive within ${Duration.format(bound)}`));
    }

    yield* clock.advanceBy({ duration: pollEvery });
  }
});

/** A rejected command from another client, which runs the emulated restore's pending action, then its observation. */
const touch = Effect.fnUntraced(function* (userId: string) {
  const api = yield* ClientOnboardingApi.clientInProcess;

  yield* api
    .StopReminders({ userId: UserId.make(userId) }, as("u-led-intruder"))
    .pipe(Effect.flip, Effect.filterOrFail(Predicate.isTagged("OnboardingForbidden")));

  const { command: _command, ...rows } = yield* Effect.fromNullishOr(
    Array.last(observationsOf(userId)).pipe(Option.getOrUndefined),
  );

  return rows;
});

type Rows = Effect.Success<ReturnType<typeof touch>>;

const snapshotAt = (userId: string, point: string) =>
  Effect.suspend(() => {
    requestSnapshot(userId, point);

    return touch(userId);
  });

const restoreTo = (userId: string, point: string, alarm: "keep" | "drop" = "keep") =>
  Effect.suspend(() => {
    requestRestore(userId, point, alarm);

    return touch(userId);
  });

const untilRows = (userId: string, done: (rows: Rows) => boolean) => until(touch(userId), done, "60 seconds");

const progressOf = Effect.fnUntraced(function* (userId: string) {
  const api = yield* ClientOnboardingApi.clientInProcess;

  return yield* api.ClientProgress.get(UserId.make(userId), as(userId));
});

const untilState = (userId: string, tag: ClientOnboardingState["_tag"]) =>
  until(progressOf(userId), (state) => state?._tag === tag, "75 seconds");

const openCase = Effect.fnUntraced(function* (userId: string) {
  const api = yield* ClientOnboardingApi.clientInProcess;
  const target = UserId.make(userId);

  yield* api.StopReminders({ userId: target }, as(userId));
  yield* api.SaveProfile({ userId: target, profile }, as(userId));
  yield* api.AcceptTerms({ userId: target }, as(userId));
  yield* api.Submit({ userId: target }, as(userId));
});

const ledgerOf = Effect.fnUntraced(function* (userId: string) {
  const ledgers = yield* CaseErasureLedger;
  const entries = yield* ledgers.entries({ userId: UserId.make(userId) });

  return Array.map(entries, (entry) => ({
    through: entry.through,
    mode: Predicate.isTagged(entry, "Case") ? entry.mode : entry._tag,
    recordedAt: entry.recordedAt,
  }));
});

type Entries = Effect.Success<ReturnType<typeof ledgerOf>>;

const untilUnledgered = (userId: string) =>
  until(ledgerOf(userId), (held) => held.length === 0, "100 seconds").pipe(Effect.asVoid);

/** Records a row as `apps/infra/test/local/case-erasure-ledger/worker.ts`'s `record` route builds it. */
const record = Effect.fnUntraced(function* (
  userId: string,
  row:
    | { readonly kind: "case"; readonly through: number; readonly openedSeq?: number; readonly mode?: "resolved" }
    | { readonly kind: "deletion"; readonly through: number }
    | { readonly kind: "churn"; readonly through: number },
) {
  const ledgers = yield* CaseErasureLedger;
  const recorded = { userId: UserId.make(userId), through: ErasedThrough.make(row.through) };
  const { Case, Churn, Deletion } = CaseErasureRequest.cases;

  const request = Match.value(row).pipe(
    Match.discriminatorsExhaustive("kind")({
      deletion: () => Deletion.make({ ...recorded, requestedAt: DateTime.makeUnsafe("2026-11-02T09:00:00Z") }),
      churn: () => Churn.make({ ...recorded, generation: Generation.make(1) }),
      case: ({ openedSeq, mode }) =>
        Case.make({
          ...recorded,
          openedSeq: AccountCaseSeq.make(openedSeq ?? 1),
          openedAt: DateTime.makeUnsafe("2026-10-27T10:00:05Z"),
          mode: mode ?? "unresolved",
        }),
    }),
  );

  return yield* ledgers.record(request);
});

const reapply = Effect.fnUntraced(function* (userId: string) {
  const caseReapply = yield* CaseReapply;

  return yield* caseReapply.reapply({ userId: UserId.make(userId) }).pipe(inWorkerEvent);
});

const expiredAlerts = Effect.fnUntraced(function* ({ alerts }: Fixture, userId: string) {
  const raised = yield* Ref.get(alerts);
  const expired = Array.filter(raised, (alert) => alert.userId === userId && alert.stage === "expired");

  return {
    stages: Array.map(expired, ({ stage }) => stage),
    expiresAt: Array.dedupe(Array.map(expired, ({ expiresAt }) => expiresAt)).length,
  };
});

const throughs = (entries: Entries) => Array.map(entries, ({ through }) => through);

const modes = (entries: Entries) => Array.map(entries, ({ through, mode }) => ({ through, mode }));

const outcome = ({ result: done }: ReapplyAnswer["reapplied"][number]): Readonly<Record<string, number | string>> =>
  ReapplyResult.match(done, {
    Erased: ({ counts }) => ({ result: "Erased", events: counts.events }),
    ReExpired: ({ through }) => ({ result: "ReExpired", through }),
    ReDeleted: ({ through }) => ({ result: "ReDeleted", through }),
    NothingToErase: ({ version }) => ({ result: "NothingToErase", version }),
    BehindUnhandled: ({ version, state }) => ({ result: "BehindUnhandled", version, state }),
    NotReapplied: () => ({ result: "NotReapplied" }),
  });

const outcomes = (answer: ReapplyAnswer) =>
  Array.map(answer.reapplied, (entry) => ({ entry: entry.through, ...outcome(entry) }));

const answered = (answer: ReapplyAnswer) => ({ version: answer.version, outcomes: outcomes(answer) });

const settled = (rows: Rows) => ({ ...rows, receipts: Array.dedupe(rows.receipts) });

const startedOver = (version: number) => ({
  state: "NotStarted",
  version,
  events: [version],
  receipts: [version],
  scheduled: [],
});

const newerJobs = ["churn:10", "remind:12h:10", "remind:1m:10", "remind:1w:10"];

/** Starts onboarding as the client, then lets the deliveries its commit hands to `waitUntil` settle. */
const startOnboarding = Effect.fnUntraced(function* (userId: string) {
  const api = yield* ClientOnboardingApi.clientInProcess;
  const clock = yield* HostClock;
  const started = yield* api.StartOnboarding({ userId: UserId.make(userId) }, as(userId));
  yield* clock.settle;

  return started;
});

describe("case erasure ledger and reapply after an emulated restore, on the in-process host", () => {
  it.effect("gives each world its own emulated-restore records, for a user id an earlier world used too", () =>
    Effect.gen(function* () {
      const userId = "u-led-twice";

      const first = yield* inLedgerWorld(() =>
        Effect.gen(function* () {
          yield* touch(userId);
          requestRestore(userId, "never-taken", "keep");

          return Array.map(observationsOf(userId), ({ command }) => command);
        }),
      );

      const second = yield* inLedgerWorld(() =>
        Effect.gen(function* () {
          const before = observationsOf(userId);
          const touched = yield* touch(userId);

          return { before, touched };
        }),
      );

      expect({ first, ...second }).toStrictEqual({
        first: ["StopReminders"],
        before: [],
        touched: { state: "NotStarted", version: 0, events: [], receipts: [], scheduled: [] },
      });
    }),
  );

  it.effect(
    "(a) a second reapply, after the restarted workflow passes the first re-expiry, changes nothing of the newer workflow",
    () =>
      inLedgerWorld(() =>
        Effect.gen(function* () {
          const userId = "u-led-reuse";
          const target = UserId.make(userId);
          const api = yield* ClientOnboardingApi.clientInProcess;

          yield* openCase(userId);
          yield* untilState(userId, "NotStarted");
          yield* restoreTo(userId, "before-case");
          const first = yield* reapply(userId);
          yield* untilState(userId, "NotStarted");
          yield* api.StartOnboarding({ userId: target }, as(userId));
          yield* api.SaveProfile({ userId: target, profile }, as(userId));
          yield* api.AcceptTerms({ userId: target }, as(userId));
          const newer = yield* touch(userId);
          const again = yield* reapply(userId);
          const after = yield* touch(userId);

          expect({
            first: outcomes(first),
            newer: { state: newer.state, events: newer.events },
            again: answered(again),
            after: { state: after.state, events: after.events },
          }).toStrictEqual({
            first: [{ entry: 8, result: "ReExpired", through: 10 }],
            newer: { state: "ReadyToSubmit", events: [11, 12, 13, 14] },
            again: {
              version: { before: 14, after: 14 },
              outcomes: [
                { entry: 8, result: "Erased", events: 0 },
                { entry: 10, result: "Erased", events: 0 },
              ],
            },
            after: { state: "ReadyToSubmit", events: [11, 12, 13, 14] },
          });
        }),
      ),
  );

  it.effect(
    "(b) erases a workflow whose restored expiry timer expired it again, which CaseErasure had already seen",
    () =>
      inLedgerWorld(() =>
        Effect.gen(function* () {
          const userId = "u-led-before-expiry";
          const clock = yield* HostClock;

          yield* openCase(userId);
          yield* untilState(userId, "NotStarted");
          const restored = yield* restoreTo(userId, "before-expiry");
          const reExpired = yield* untilRows(userId, ({ version }) => version === 8);
          yield* clock.advanceBy({ duration: "3 seconds" });
          const unerased = yield* touch(userId);
          const first = yield* reapply(userId);
          const after = yield* touch(userId);

          expect({
            restored: { state: restored.state, version: restored.version, events: restored.events },
            reExpired: { state: reExpired.state, events: reExpired.events },
            unerased: { state: unerased.state, events: unerased.events },
            first: answered(first),
            after: settled(after),
          }).toStrictEqual({
            restored: { state: "Finishing", version: 7, events: [1, 2, 3, 4, 5, 6, 7] },
            reExpired: { state: "Expired", events: [1, 2, 3, 4, 5, 6, 7, 8] },
            unerased: { state: "Expired", events: [1, 2, 3, 4, 5, 6, 7, 8] },
            first: { version: { before: 8, after: 9 }, outcomes: [{ entry: 8, result: "Erased", events: 8 }] },
            after: startedOver(10),
          });
        }),
      ),
  );

  it.effect(
    "(b) re-expires a workflow restored before its expiry with no alarm above every seen seq, so CaseErasure erases it",
    () =>
      inLedgerWorld(() =>
        Effect.gen(function* () {
          const userId = "u-led-no-alarm";

          yield* openCase(userId);
          yield* untilState(userId, "NotStarted");
          const restored = yield* restoreTo(userId, "before-expiry", "drop");
          const first = yield* reapply(userId);
          yield* untilState(userId, "NotStarted");
          const after = yield* touch(userId);
          const entries = yield* ledgerOf(userId);

          expect({
            restored: {
              state: restored.state,
              version: restored.version,
              caseTimers: Array.filter(restored.scheduled, (id) => String.startsWith("case-")(id)),
            },
            first: answered(first),
            after: settled(after),
            entries: throughs(entries),
          }).toStrictEqual({
            restored: { state: "Finishing", version: 7, caseTimers: ["case-expire:5"] },
            first: { version: { before: 7, after: 9 }, outcomes: [{ entry: 8, result: "ReExpired", through: 10 }] },
            after: startedOver(11),
            entries: [8, 10],
          });
        }),
      ),
  );

  it.effect(
    "(b) re-expires a workflow restored before its expiry with no alarm whose client acted before reapply, so its profile is erased",
    () =>
      inLedgerWorld(() =>
        Effect.gen(function* () {
          const userId = "u-led-diverged";
          const target = UserId.make(userId);
          const api = yield* ClientOnboardingApi.clientInProcess;

          yield* api.StartOnboarding({ userId: target }, as(userId));
          yield* api.SaveProfile({ userId: target, profile }, as(userId));
          yield* api.AcceptTerms({ userId: target }, as(userId));
          yield* api.Submit({ userId: target }, as(userId));
          yield* untilState(userId, "NotStarted");
          const restored = yield* restoreTo(userId, "before-expiry", "drop");
          yield* api.StopReminders({ userId: target }, as(userId));
          const diverged = yield* touch(userId);
          const first = yield* reapply(userId);
          const erased = yield* untilState(userId, "NotStarted");
          const after = yield* touch(userId);
          const entries = yield* ledgerOf(userId);

          expect({
            restored: { state: restored.state, version: restored.version },
            diverged: { state: diverged.state, version: diverged.version },
            first: answered(first),
            erased,
            after: settled(after),
            entries: throughs(entries),
          }).toStrictEqual({
            restored: { state: "Finishing", version: 7 },
            diverged: { state: "Finishing", version: 8 },
            first: { version: { before: 8, after: 9 }, outcomes: [{ entry: 8, result: "ReExpired", through: 10 }] },
            erased: ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }),
            after: startedOver(11),
            entries: [8, 10],
          });
        }),
      ),
  );

  it.effect(
    "(b) re-expires a workflow restored before its expiry when an earlier reapply advanced it and then failed",
    () =>
      inLedgerWorld((fixture) =>
        Effect.gen(function* () {
          const userId = "u-led-gap";

          yield* openCase(userId);
          yield* untilState(userId, "NotStarted");
          const restored = yield* restoreTo(userId, "before-expiry", "drop");
          yield* Ref.update(fixture.failNextRecord, Array.append(userId));
          const failed = yield* reapply(userId).pipe(Effect.flip);
          const advanced = yield* touch(userId);
          const second = yield* reapply(userId);
          const erased = yield* untilState(userId, "NotStarted");
          const after = yield* touch(userId);

          expect({
            restored: { state: restored.state, version: restored.version },
            failed: failed._tag,
            advanced: { state: advanced.state, version: advanced.version, events: advanced.events },
            second: answered(second),
            erased,
            after: settled(after),
          }).toStrictEqual({
            restored: { state: "Finishing", version: 7 },
            failed: "CaseErasureLedgerUnavailable",
            advanced: { state: "Finishing", version: 9, events: [1, 2, 3, 4, 5, 6, 7] },
            second: { version: { before: 9, after: 9 }, outcomes: [{ entry: 8, result: "ReExpired", through: 10 }] },
            erased: ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }),
            after: startedOver(11),
          });
        }),
      ),
  );

  it.effect(
    "(c) erases a workflow restored between its expiry and the erase, and confirms it so onboarding can start again",
    () =>
      inLedgerWorld(() =>
        Effect.gen(function* () {
          const userId = "u-led-late";

          yield* openCase(userId);
          yield* untilState(userId, "Expired");
          const held = yield* snapshotAt(userId, "after-expiry");
          yield* untilState(userId, "NotStarted");
          const restored = yield* restoreTo(userId, "after-expiry");
          const first = yield* reapply(userId);
          const after = yield* touch(userId);
          const progress = yield* startOnboarding(userId);

          expect({
            held: { state: held.state, events: held.events },
            restored: { state: restored.state, version: restored.version, events: restored.events },
            first: answered(first),
            after: settled(after),
            progress: progress.reply.state,
          }).toStrictEqual({
            held: { state: "Expired", events: [1, 2, 3, 4, 5, 6, 7, 8] },
            restored: { state: "Expired", version: 8, events: [1, 2, 3, 4, 5, 6, 7, 8] },
            first: { version: { before: 8, after: 9 }, outcomes: [{ entry: 8, result: "Erased", events: 8 }] },
            after: startedOver(10),
            progress: "in-progress",
          });
        }),
      ),
  );

  const strandedAfter = Effect.fnUntraced(function* <E, R>(
    fixture: Fixture,
    userId: string,
    rewriteLedger: Effect.Effect<void, E, R>,
  ) {
    const clock = yield* HostClock;

    yield* openCase(userId);
    yield* untilState(userId, "Expired");
    yield* snapshotAt(userId, "after-expiry");
    yield* untilState(userId, "NotStarted");
    yield* rewriteLedger;
    const ledgered = yield* ledgerOf(userId);
    const restored = yield* restoreTo(userId, "after-expiry");
    yield* clock.advanceBy({ duration: "3 seconds" });
    const unerased = yield* touch(userId);
    const first = yield* reapply(userId);
    const after = yield* touch(userId);
    const entries = yield* ledgerOf(userId);
    const alerts = yield* expiredAlerts(fixture, userId);
    const progress = yield* startOnboarding(userId);

    return {
      ledgered: modes(ledgered),
      restored: { state: restored.state, version: restored.version, events: restored.events },
      unerased: { state: unerased.state, events: unerased.events },
      first: answered(first),
      after: settled(after),
      entries: modes(entries),
      alerts,
      progress: progress.reply.state,
    };
  });

  const stranded = (ledgered: ReadonlyArray<{ readonly through: number; readonly mode: string }>) => ({
    ledgered,
    restored: { state: "Expired", version: 8, events: [1, 2, 3, 4, 5, 6, 7, 8] },
    unerased: { state: "Expired", events: [1, 2, 3, 4, 5, 6, 7, 8] },
    first: { version: { before: 8, after: 9 }, outcomes: [{ entry: 8, result: "Erased", events: 8 }] },
    after: startedOver(10),
    entries: [{ through: 8, mode: "unresolved" }],
    alerts: { stages: ["expired", "expired"], expiresAt: 1 },
    progress: "in-progress",
  });

  it.effect(
    "(c) completes a restored expiry CaseErasure already saw, under a ledger row with a different outcome, so the client can start over",
    () =>
      inLedgerWorld((fixture) =>
        Effect.gen(function* () {
          const userId = "u-led-late-mismatch";

          const observed = yield* strandedAfter(
            fixture,
            userId,
            record(userId, { kind: "case", through: 8, openedSeq: 5, mode: "resolved" }).pipe(Effect.asVoid),
          );

          expect(observed).toStrictEqual(stranded([{ through: 8, mode: "resolved" }]));
        }),
      ),
  );

  it.effect(
    "(c) completes a restored expiry CaseErasure already saw, whose ledger row has expired, so the client can start over",
    () =>
      inLedgerWorld((fixture) =>
        Effect.gen(function* () {
          const userId = "u-led-late-unledgered";

          const observed = yield* strandedAfter(fixture, userId, untilUnledgered(userId));

          expect(observed).toStrictEqual(stranded([]));
        }),
      ),
  );

  it.effect(
    "(c) confirms a workflow restored between its erase and its confirmation, whose ledger row has expired, so the client can start over",
    () =>
      inLedgerWorld((fixture) =>
        Effect.gen(function* () {
          const userId = "u-led-erased-unconfirmed";

          yield* openCase(userId);
          yield* untilState(userId, "NotStarted");
          yield* untilUnledgered(userId);
          const restored = yield* restoreTo(userId, "before-confirm");
          const first = yield* reapply(userId);
          const after = yield* touch(userId);
          const alerts = yield* expiredAlerts(fixture, userId);
          const progress = yield* startOnboarding(userId);

          expect({
            restored: { state: restored.state, version: restored.version, events: restored.events },
            first,
            after: settled(after),
            alerts,
            progress: progress.reply.state,
          }).toStrictEqual({
            restored: { state: "Expired", version: 8, events: [] },
            first: { version: { before: 8, after: 9 }, reapplied: [], confirmed: 8 },
            after: startedOver(10),
            alerts: { stages: ["expired"], expiresAt: 1 },
            progress: "in-progress",
          });
        }),
      ),
  );

  it.effect(
    "(d) leaves a workflow restored after its confirmation, and its newer workflow, as they are, past the step a restore lost",
    () =>
      inLedgerWorld(() =>
        Effect.gen(function* () {
          const userId = "u-led-after";
          const api = yield* ClientOnboardingApi.clientInProcess;

          yield* openCase(userId);
          yield* untilState(userId, "NotStarted");
          yield* api.StartOnboarding({ userId: UserId.make(userId) }, as(userId));
          yield* untilRows(userId, ({ scheduled }) => scheduled.length === newerJobs.length);
          const held = yield* snapshotAt(userId, "after-confirm");
          yield* api.SaveProfile({ userId: UserId.make(userId), profile }, as(userId));
          yield* untilRows(userId, ({ scheduled }) => scheduled.includes("churn:11"));
          const restored = yield* restoreTo(userId, "after-confirm");
          const before = yield* ledgerOf(userId);
          const first = yield* reapply(userId);
          const after = yield* touch(userId);
          const entries = yield* ledgerOf(userId);

          const recordedAgain = Array.zipWith(before, entries, (earlier, later) =>
            DateTime.isGreaterThan(later.recordedAt, earlier.recordedAt),
          );

          expect({
            held,
            restored,
            first: answered(first),
            after,
            entries: throughs(entries),
            recordedAgain,
          }).toStrictEqual({
            held: { state: "NeedsProfile", version: 10, events: [9, 10], receipts: [9, 10], scheduled: newerJobs },
            restored: { state: "NeedsProfile", version: 10, events: [9, 10], receipts: [9, 10], scheduled: newerJobs },
            first: { version: { before: 10, after: 11 }, outcomes: [{ entry: 8, result: "Erased", events: 0 }] },
            after: { state: "NeedsProfile", version: 11, events: [9, 10], receipts: [9, 10], scheduled: newerJobs },
            entries: [8],
            recordedAgain: [true],
          });
        }),
      ),
  );

  it.effect(
    "advances a client without ledger entries past the seqs its policies saw, so its next step after a restore reaches Reminders",
    () =>
      inLedgerWorld(() =>
        Effect.gen(function* () {
          const userId = "u-led-no-case";
          const target = UserId.make(userId);
          const api = yield* ClientOnboardingApi.clientInProcess;

          yield* api.StopReminders({ userId: target }, as(userId));
          yield* api.SaveProfile({ userId: target, profile }, as(userId));
          yield* api.AcceptTerms({ userId: target }, as(userId));
          yield* untilRows(userId, ({ scheduled }) => scheduled.includes("churn:3"));
          const restored = yield* restoreTo(userId, "before-profile");
          const answer = yield* reapply(userId);
          yield* api.SaveProfile({ userId: target, profile }, as(userId));
          const saved = yield* untilRows(userId, ({ scheduled }) => scheduled.includes("churn:4"));

          expect({
            restored: { state: restored.state, version: restored.version, scheduled: restored.scheduled },
            answer,
            saved: { state: saved.state, version: saved.version, events: saved.events, scheduled: saved.scheduled },
          }).toStrictEqual({
            restored: { state: "NotStarted", version: 1, scheduled: [] },
            answer: { version: { before: 1, after: 3 }, reapplied: [] },
            saved: {
              state: "NeedsTerms",
              version: 4,
              events: [1, 4],
              scheduled: ["churn:4", "remind:12h:4", "remind:1m:4", "remind:1w:4"],
            },
          });
        }),
      ),
  );

  it.effect(
    "reports nothing to erase for an entry ahead of a workflow that never started, moves it past the entry, and keeps one entry for a repeated write",
    () =>
      inLedgerWorld(() =>
        Effect.gen(function* () {
          const userId = "u-led-fresh";

          yield* record(userId, { kind: "case", through: 9 });
          yield* record(userId, { kind: "case", through: 9 });
          const entries = yield* ledgerOf(userId);
          const answer = yield* reapply(userId);
          const after = yield* touch(userId);

          expect({ entries: throughs(entries), answer: answered(answer), after }).toStrictEqual({
            entries: [9],
            answer: {
              version: { before: 0, after: 9 },
              outcomes: [{ entry: 9, result: "NothingToErase", version: 0 }],
            },
            after: { state: "NotStarted", version: 9, events: [], receipts: [], scheduled: [] },
          });
        }),
      ),
  );

  it.effect(
    "deletes again a workflow restored behind a deletion entry, answers every entry with that deletion, re-records each, and deletes the auth user",
    () =>
      inLedgerWorld((fixture) =>
        Effect.gen(function* () {
          const userId = "u-led-other-kinds";
          const clock = yield* HostClock;

          yield* record(userId, { kind: "case", through: 4 });
          yield* record(userId, { kind: "deletion", through: 6 });
          yield* record(userId, { kind: "churn", through: 9 });
          const before = yield* ledgerOf(userId);
          yield* clock.advanceBy({ duration: "1 second" });
          const answer = yield* reapply(userId);
          yield* untilState(userId, "Deleted");
          const entries = yield* until(ledgerOf(userId), (held) => held.length === 4, "60 seconds");

          const deletions = yield* until(
            Ref.get(fixture.authDeletions),
            (deleted) => deleted.length === 2,
            "60 seconds",
          );

          const after = yield* touch(userId);

          expect({
            entries: modes(entries),
            recordedAgain: Array.map(
              Array.take(entries, 3),
              ({ recordedAt }, index) =>
                !Option.contains(
                  Option.map(Array.get(before, index), (earlier) => earlier.recordedAt),
                  recordedAt,
                ),
            ),
            reapplied: Array.map(answer.reapplied, ({ _tag, through, result }) => `${_tag} ${through}: ${result._tag}`),
            authUser: Array.map(answer.reapplied, (entry) =>
              ReappliedErasure.match(entry, {
                Case: () => "none",
                Deletion: ({ authUser }) => authUser ?? "none",
                Churn: () => "none",
              }),
            ),
            version: answer.version,
            outcomes: outcomes(answer),
            deletions,
            after: settled(after),
          }).toStrictEqual({
            entries: [
              { through: 4, mode: "unresolved" },
              { through: 6, mode: "Deletion" },
              { through: 9, mode: "Churn" },
              { through: 10, mode: "Deletion" },
            ],
            recordedAgain: [true, true, true],
            reapplied: ["Case 4: ReDeleted", "Deletion 6: ReDeleted", "Churn 9: ReDeleted"],
            authUser: ["none", "deleted", "none"],
            version: { before: 0, after: 9 },
            outcomes: [
              { entry: 4, result: "ReDeleted", through: 10 },
              { entry: 6, result: "ReDeleted", through: 10 },
              { entry: 9, result: "ReDeleted", through: 10 },
            ],
            deletions: [userId, userId],
            after: { state: "Deleted", version: 10, events: [], receipts: [], scheduled: [] },
          });
        }),
      ),
  );

  it.effect("reapplies nothing and keeps the version for a client without ledger entries or seen seqs", () =>
    inLedgerWorld(() =>
      Effect.gen(function* () {
        const userId = "u-led-none";

        const answer = yield* reapply(userId);
        const after = yield* touch(userId);

        expect({ answer, after }).toStrictEqual({
          answer: { version: { before: 0, after: 0 }, reapplied: [] },
          after: { state: "NotStarted", version: 0, events: [], receipts: [], scheduled: [] },
        });
      }),
    ),
  );

  it.effect("the ledger's alarm deletes an entry exactly when its retention window has passed", () =>
    inLedgerWorld(() =>
      Effect.gen(function* () {
        const userId = "u-led-expiry";
        const clock = yield* HostClock;

        const entry = yield* record(userId, { kind: "case", through: 3 });
        const expiresAt = DateTime.addDuration(entry.recordedAt, ledgerWindow);

        yield* clock.advanceTo({ at: DateTime.subtractDuration(expiresAt, Duration.millis(1)) });
        const justBefore = yield* ledgerOf(userId);
        yield* clock.advanceTo({ at: expiresAt });
        const atExpiry = yield* ledgerOf(userId);
        const afterExpiry = yield* reapply(userId);

        expect({
          justBefore: throughs(justBefore),
          atExpiry: throughs(atExpiry),
          after: afterExpiry.reapplied,
        }).toStrictEqual({ justBefore: [3], atExpiry: [], after: [] });
      }),
    ),
  );
});
