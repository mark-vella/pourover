import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { expect } from "@effect/vitest";

import { CaseErasureResult } from "@pourover/onboarding/Client/CaseStore.external";
import { ClientOnboardingState } from "@pourover/onboarding/Client/ClientOnboardingState";
import { makeClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { UserId } from "@pourover/onboarding/UserId";

import { ScenarioDriver } from "../ScenarioDriver.ts";
import * as RetentionWorld from "./RetentionWorld.ts";

/** One retention scenario shared by fast and full runners: title, world name, and driver-only body. */
export type Scenario = {
  readonly title: string;
  readonly world: RetentionWorld.WorldName;
  readonly run: Effect.Effect<void, never, ScenarioDriver>;
};

const scenario = <E>(input: {
  readonly title: string;
  readonly world: RetentionWorld.WorldName;
  readonly body: Effect.Effect<void, E, ScenarioDriver>;
}): Scenario => ({
  title: input.title,
  world: input.world,
  run: Effect.orDie(input.body),
});

const as = (userId: string) => ({ headers: { cookie: `session=${userId}` } });

const profile = { displayName: "Sam", countryCode: "MT" } as const;

const HostErased = Schema.TaggedStruct("Erased", {
  counts: Schema.Struct({ events: Schema.Int, receipts: Schema.Int, outbox: Schema.Int, scheduled: Schema.Int }),
});

const HostBehind = Schema.TaggedStruct("Behind", { version: Schema.Int });

const erased = (counts: { readonly events: number; readonly receipts: number; readonly scheduled: number }) => ({
  call: "eraseHistory",
  result: HostErased.make({ counts: { ...counts, outbox: 0 } }),
});

const purgedPolicies = ["AccountWrite", "Reminders", "ReminderDelivery", "AccountCaseRetention", "AccountCaseAlerts"];

const purges = (purged: ReadonlyArray<number>) =>
  Function.pipe(
    Array.zip(purgedPolicies, purged),
    Array.map(([policy, count]) => ({
      call: `purgeInbox ${policy}`,
      result: { purged: count },
    })),
  );

const noResidue = Array.map([...purgedPolicies, "CaseErasure"], (policy) => ({ policy, purged: 0 }));

const calls = (erasures: ReadonlyArray<RetentionWorld.Erasure>) =>
  Array.map(erasures, (erasure) => ({ call: erasure.call, result: erasure.result }));

const outcomes = (raised: ReadonlyArray<RetentionWorld.Raised>) =>
  Array.map(raised, (alert) => `${alert.stage} ${alert.outcome}`);

const handled = (stored: ReadonlyArray<RetentionWorld.Stored>, command: string) =>
  Function.pipe(
    stored,
    Array.filter((entry) => entry.command === command),
    Array.map((entry) => ({ version: entry.version, outbox: entry.outbox, recorded: entry.recorded })),
  );

const erasureRuns = (runs: ReadonlyArray<RetentionWorld.Run>) =>
  Function.pipe(
    runs,
    Array.filter((run) => run.policy === "CaseErasure"),
    Array.map((run) => ({ seq: run.seq, held: run.held, outcome: run.outcome })),
  );

const caseOpened = (state: ClientOnboardingState) =>
  Predicate.isTagged(state, "Finishing") && Predicate.isTagged(state.accountWrite, "ResolutionRequired");

const untilState = Effect.fnUntraced(function* (input: {
  readonly userId: string;
  readonly reached: (state: ClientOnboardingState) => boolean;
  readonly within: `${number} seconds`;
}) {
  const driver = yield* ScenarioDriver;

  return yield* driver.until({
    read: driver.state({ userId: input.userId }),
    done: input.reached,
    within: input.within,
  });
});

const untilStarted = Effect.fnUntraced(function* (input: {
  readonly userId: string;
  readonly within: `${number} seconds`;
}) {
  const driver = yield* ScenarioDriver;

  return yield* driver.until({
    read: driver.api.ClientProgress.get(UserId.make(input.userId), as(input.userId)),
    done: Predicate.isTagged("NotStarted"),
    within: input.within,
  });
});

const settledErasure = Effect.fnUntraced(function* (input: { readonly userId: string; readonly count: number }) {
  const driver = yield* ScenarioDriver;

  return yield* driver.until({
    read: driver.records({ userId: input.userId }),
    done: (records) => {
      const erasing = Array.filter(records.runs, (run) => run.policy === "CaseErasure");

      return (
        erasing.length >= input.count &&
        Array.every(erasing, (run) => (run.outcome === "ok" ? run.acknowledged : run.outcome !== "running"))
      );
    },
    within: "60 seconds",
  });
});

const openCase = Effect.fnUntraced(function* (userId: string) {
  const { api, settle } = yield* ScenarioDriver;
  const target = UserId.make(userId);

  yield* api.StopReminders({ userId: target }, as(userId));
  yield* settle;
  yield* api.SaveProfile({ userId: target, profile }, as(userId));
  yield* settle;
  yield* api.AcceptTerms({ userId: target }, as(userId));
  yield* settle;
  yield* api.Submit({ userId: target }, as(userId));
});

const erasesAnExpiredCase = scenario({
  title:
    "erases an expired case through its expiry event, keeps the stopped reminders, and starts again at the next seq",
  world: "retention",
  body: Effect.gen(function* () {
    const userId = RetentionWorld.users.sam;
    const target = UserId.make(userId);
    const driver = yield* ScenarioDriver;
    const { api } = driver;

    yield* openCase(userId);
    const erasedState = yield* untilStarted({ userId, within: "40 seconds" });

    const afterErase = yield* settledErasure({ userId, count: 1 });
    const retryAfterExpiry = yield* driver.retry({ userId });

    const restarted = yield* api.StartOnboarding({ userId: target }, as(userId));
    yield* driver.settle;

    const state = yield* api.ClientProgress.get(target, {
      atLeast: { stream: restarted.stream, version: restarted.version },
      ...as(userId),
    });

    const afterRestart = yield* driver.records({ userId });

    const entryOf = (stored: ReadonlyArray<RetentionWorld.Stored>, command: string) =>
      Function.pipe(
        stored,
        Array.findLast((entry) => entry.command === command),
        Option.map((entry) => ({
          command,
          version: entry.version,
          events: entry.events,
          receipts: entry.receipts,
          scheduled: entry.scheduled,
        })),
      );

    expect({
      erased: erasedState,
      alerted: outcomes(afterErase.alerts),
      erasures: calls(afterErase.erasures),
      confirmed: entryOf(afterErase.stored, "ConfirmCaseErased"),
      retryAfterExpiry,
      restarted: [restarted.reply.state, restarted.reply.next],
      state: Predicate.isTagged(state, "NeedsProfile")
        ? { reminders: state.reminders, generation: state.generation }
        : state,
      atRestart: entryOf(afterRestart.stored, "StartOnboarding"),
    }).toStrictEqual({
      erased: ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }),
      alerted: ["review raised", "final-notice raised", "expired raised"],
      erasures: [erased({ events: 8, receipts: 8, scheduled: 9 }), ...purges([0, 0, 0, 0, 0])],
      confirmed: Option.some({ command: "ConfirmCaseErased", version: 8, events: [], receipts: [], scheduled: [] }),
      retryAfterExpiry: "MaintenanceTargetMissing",
      restarted: ["in-progress", ["profile"]],
      state: { reminders: "stopped", generation: 10 },
      atRestart: Option.some({
        command: "StartOnboarding",
        version: 9,
        events: [9],
        receipts: [{ id: expect.any(globalThis.String), version: 9 }],
        scheduled: [],
      }),
    });
  }),
});

const purgesAStuckAlert = scenario({
  title: "purges the undelivered rows a stuck review alert holds through the expiry, and still raises the expiry alert",
  world: "retention",
  body: Effect.gen(function* () {
    const userId = RetentionWorld.users.stuck;

    yield* openCase(userId);
    yield* untilStarted({ userId, within: "40 seconds" });
    const { erasures, alerts } = yield* settledErasure({ userId, count: 1 });
    const erasedAt = erasures[0]?.step ?? Infinity;

    const raised = (when: (step: number) => boolean) =>
      Function.pipe(
        alerts,
        Array.filter((alert) => when(alert.step)),
        Array.map((alert) => `${alert.stage} ${alert.outcome}`),
        Array.dedupe,
      );

    expect({
      purged: calls(erasures).slice(1),
      beforeErase: raised((step) => step < erasedAt),
      afterErase: raised((step) => step > erasedAt),
    }).toStrictEqual({
      purged: purges([0, 0, 0, 0, 2]),
      beforeErase: ["review failed"],
      afterErase: ["expired raised"],
    });
  }),
});

const retriesAFailedExpiryAlert = scenario({
  title:
    "retries an expiry alert whose first raise fails after the erase, raising it at least once before the erase is confirmed",
  world: "retention",
  body: Effect.gen(function* () {
    const userId = RetentionWorld.users.flaky;

    yield* openCase(userId);
    const erasedState = yield* untilStarted({ userId, within: "90 seconds" });
    const records = yield* settledErasure({ userId, count: 2 });

    expect({
      erased: erasedState?._tag ?? null,
      alerted: outcomes(records.alerts),
      erases: Function.pipe(
        records.erasures,
        Array.filter((erasure) => erasure.call === "eraseHistory"),
        Array.map((erasure) => erasure.result),
      ),
    }).toStrictEqual({
      erased: "NotStarted",
      alerted: ["review raised", "final-notice raised", "expired failed", "expired raised"],
      erases: [
        HostErased.make({ counts: { events: 8, receipts: 8, outbox: 0, scheduled: 9 } }),
        HostErased.make({ counts: { events: 0, receipts: 0, outbox: 0, scheduled: 0 } }),
      ],
    });
  }),
});

const letsALateWriteLand = scenario({
  title:
    "lets an account write that lands after expiry mark the account, records nothing from it, and still erases the case",
  world: "faults",
  body: Effect.gen(function* () {
    const userId = RetentionWorld.users.heldWrite;
    const driver = yield* ScenarioDriver;

    yield* openCase(userId);
    yield* untilState({ userId, reached: caseOpened, within: "20 seconds" });
    const retried = yield* driver.retry({ userId });
    const state = yield* untilState({ userId, reached: Predicate.isTagged("NotStarted"), within: "40 seconds" });
    const records = yield* settledErasure({ userId, count: 1 });
    const left = yield* driver.residue({ userId, through: 9 });

    const [, late] = records.writes;
    const erasedAt = records.erasures[0]?.step ?? 0;

    const erasingAt = Function.pipe(
      records.runs,
      Array.findFirst((run) => run.policy === "CaseErasure"),
      Option.map((run) => run.startedAt),
      Option.getOrElse(() => Infinity),
    );

    expect({
      retried,
      written: Array.map(records.writes, (write) => write.outcome),
      landedAfterTheExpiryCommitted: (late?.endedAt ?? 0) > erasingAt,
      landedBeforeTheErase: (late?.endedAt ?? Infinity) < erasedAt,
      decided: Function.pipe(
        records.stored,
        Array.map((entry) => entry.command),
        Array.filter((command) => ["ExpireAccountCase", "CompleteOnboarding", "ConfirmCaseErased"].includes(command)),
      ),
      completed: handled(records.stored, "CompleteOnboarding"),
      confirmed: handled(records.stored, "ConfirmCaseErased"),
      erasures: calls(records.erasures),
      alerted: outcomes(records.alerts),
      state,
      residue: left,
    }).toStrictEqual({
      retried: "accepted",
      written: ["not-writable", "onboarded"],
      landedAfterTheExpiryCommitted: true,
      landedBeforeTheErase: true,
      decided: ["ExpireAccountCase", "CompleteOnboarding", "ConfirmCaseErased"],
      completed: [{ version: 9, outbox: [], recorded: [] }],
      confirmed: [{ version: 9, outbox: [], recorded: ["CaseErased"] }],
      erasures: [erased({ events: 9, receipts: 12, scheduled: 8 }), ...purges([0, 0, 0, 0, 0])],
      alerted: ["review raised", "final-notice raised", "expired raised"],
      state: ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }),
      residue: noResidue,
    });
  }),
});

const sendsNoLateReminder = scenario({
  title: "sends no mail for a reminder a drain already listed when the erase deleted its row",
  world: "faults",
  body: Effect.gen(function* () {
    const userId = RetentionWorld.users.lateMail;
    const target = UserId.make(userId);
    const driver = yield* ScenarioDriver;
    const { api } = driver;

    yield* api.SaveProfile({ userId: target, profile }, as(userId));
    yield* api.AcceptTerms({ userId: target }, as(userId));
    yield* driver.until({
      read: driver.records({ userId }),
      done: (records) => Array.some(records.runs, (run) => run.policy === "ReminderDelivery" && run.held),
      within: "20 seconds",
    });
    yield* api.Submit({ userId: target }, as(userId));
    const state = yield* untilState({ userId, reached: Predicate.isTagged("NotStarted"), within: "40 seconds" });

    const records = yield* driver.until({
      read: driver.records({ userId }),
      done: (current) => Array.some(current.runs, (run) => run.policy === "ReminderDelivery" && run.outcome === "ok"),
      within: "20 seconds",
    });

    const purgedAt = Function.pipe(
      records.erasures,
      Array.findFirst((erasure) => erasure.call === "purgeInbox ReminderDelivery"),
      Option.map((erasure) => erasure.step),
      Option.getOrElse(() => Infinity),
    );

    expect({
      reminders: Function.pipe(
        records.runs,
        Array.filter((run) => run.policy === "ReminderDelivery"),
        Array.map((run) => ({
          seq: run.seq,
          tag: run.tag,
          held: run.held,
          outcome: run.outcome,
          ranAfterThePurge: (run.ranAt ?? 0) > purgedAt,
        })),
      ),
      erasures: calls(records.erasures),
      sent: records.mail,
      state,
    }).toStrictEqual({
      reminders: [{ seq: 3, tag: "ReminderDue", held: true, outcome: "ok", ranAfterThePurge: true }],
      erasures: [erased({ events: 8, receipts: 9, scheduled: 7 }), ...purges([0, 0, 1, 0, 0])],
      sent: [],
      state: ClientOnboardingState.cases.NotStarted.make({ reminders: "active" }),
    });
  }),
});

const refusesARetryAtExpiry = scenario({
  title: "refuses a maintenance retry while the case is expired and after it is erased",
  world: "faults",
  body: Effect.gen(function* () {
    const userId = RetentionWorld.users.retryAtExpiry;
    const driver = yield* ScenarioDriver;

    yield* openCase(userId);
    const expired = yield* untilState({ userId, reached: Predicate.isTagged("Expired"), within: "40 seconds" });
    const whileExpired = yield* driver.retry({ userId });
    yield* driver.release({ userId });
    const state = yield* untilState({ userId, reached: Predicate.isTagged("NotStarted"), within: "20 seconds" });
    const afterErase = yield* driver.retry({ userId });
    const records = yield* driver.records({ userId });

    expect({
      expired: Predicate.isTagged(expired, "Expired") ? [expired.erasedThrough, expired.reminders] : expired,
      answers: [whileExpired, afterErase],
      retries: handled(records.stored, "ResolveAccountResolution"),
      state,
    }).toStrictEqual({
      expired: [8, "stopped"],
      answers: ["MaintenanceNotApplicable", "MaintenanceTargetMissing"],
      retries: [
        { version: 8, outbox: [], recorded: "rejected" },
        { version: 9, outbox: [], recorded: "rejected" },
      ],
      state: ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }),
    });
  }),
});

const erasesNothingOfANewerCase = scenario({
  title: "erases nothing of a newer case when the old case's erasure is redelivered after the user started again",
  world: "faults",
  body: Effect.gen(function* () {
    const userId = RetentionWorld.users.restart;
    const target = UserId.make(userId);
    const driver = yield* ScenarioDriver;
    const { api } = driver;

    yield* openCase(userId);
    yield* untilState({ userId, reached: Predicate.isTagged("NotStarted"), within: "40 seconds" });
    yield* driver.until({
      read: driver.records({ userId }),
      done: (records) => Array.some(erasureRuns(records.runs), (run) => run.held),
      within: "30 seconds",
    });

    yield* api.StartOnboarding({ userId: target }, as(userId));
    yield* api.SaveProfile({ userId: target, profile }, as(userId));
    yield* api.AcceptTerms({ userId: target }, as(userId));
    yield* api.Submit({ userId: target }, as(userId));

    const state = yield* untilState({
      userId,
      reached: (current) => Predicate.isTagged(current, "NotStarted") && current.reminders === "stopped",
      within: "60 seconds",
    });

    const records = yield* settledErasure({ userId, count: 3 });
    const [, redelivery] = Array.filter(records.runs, (run) => run.policy === "CaseErasure");
    const [, newerCaseArmed] = records.armedExpiries;

    expect({
      armed: Array.map(records.armedExpiries, (armed) => armed.commandId),
      redeliveryRanAfterTheNewerCaseArmed: (redelivery?.ranAt ?? 0) > (newerCaseArmed?.step ?? Infinity),
      erasing: erasureRuns(records.runs),
      erasures: calls(records.erasures),
      alerted: outcomes(records.alerts),
      state,
    }).toStrictEqual({
      armed: ["case-expire:5", "case-expire:14"],
      redeliveryRanAfterTheNewerCaseArmed: true,
      erasing: [
        { seq: 8, held: false, outcome: "crashed" },
        { seq: 8, held: true, outcome: "ok" },
        { seq: 17, held: false, outcome: "ok" },
      ],
      erasures: [
        erased({ events: 8, receipts: 10, scheduled: 7 }),
        ...purges([0, 0, 0, 0, 0]),
        erased({ events: 9, receipts: 12, scheduled: 10 }),
        ...purges([0, 0, 0, 0, 0]),
      ],
      alerted: [
        "review raised",
        "final-notice raised",
        "expired raised",
        "review raised",
        "final-notice raised",
        "expired raised",
      ],
      state: ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }),
    });
  }),
});

const acknowledgesAVersionZeroErasure = scenario({
  title: "acknowledges an erasure delivered to an object that never wrote, and the store answers Behind there",
  world: "faults",
  body: Effect.gen(function* () {
    const userId = RetentionWorld.users.versionZero;
    const driver = yield* ScenarioDriver;

    yield* driver.deliverToVersionZero({ userId });
    const delivered = yield* settledErasure({ userId, count: 1 });
    const left = yield* driver.residue({ userId, through: 8 });
    const behind = yield* driver.eraseVersionZero({ userId });
    const state = yield* driver.state({ userId });
    const records = yield* driver.records({ userId });

    expect({
      erasing: erasureRuns(delivered.runs),
      residue: left,
      viaPolicy: calls(delivered.erasures),
      behind,
      erasures: calls(records.erasures),
      alerted: records.alerts,
      stored: records.stored,
      state,
    }).toStrictEqual({
      erasing: [{ seq: 8, held: false, outcome: "ok" }],
      residue: noResidue,
      viaPolicy: [],
      behind: CaseErasureResult.cases.Behind.make({ version: 0 }),
      erasures: [{ call: "eraseHistory", result: HostBehind.make({ version: 0 }) }],
      alerted: [],
      stored: [],
      state: ClientOnboardingState.cases.NotStarted.make({ reminders: "active" }),
    });
  }),
});

const convergesAfterACrashedErase = scenario({
  title: "converges after a crash between the history erase and the inbox purges, raising the expiry alert once",
  world: "faults",
  body: Effect.gen(function* () {
    const userId = RetentionWorld.users.crashAfterErase;
    const driver = yield* ScenarioDriver;

    yield* openCase(userId);
    const state = yield* untilState({ userId, reached: Predicate.isTagged("NotStarted"), within: "60 seconds" });
    const records = yield* settledErasure({ userId, count: 2 });
    const left = yield* driver.residue({ userId, through: 8 });
    const erasedAt = records.erasures[0]?.step ?? Infinity;

    expect({
      erasing: erasureRuns(records.runs),
      erasures: calls(records.erasures),
      alertedAfterTheErase: outcomes(Array.filter(records.alerts, (alert) => alert.step > erasedAt)),
      alertRunsAfterTheErase: Function.pipe(
        records.runs,
        Array.filter((run) => run.policy === "AccountCaseAlerts" && run.startedAt > erasedAt),
        Array.map((run) => ({ seq: run.seq, outcome: run.outcome })),
      ),
      state,
      residue: left,
    }).toStrictEqual({
      erasing: [
        { seq: 8, held: false, outcome: "failed" },
        { seq: 8, held: false, outcome: "ok" },
      ],
      erasures: [
        erased({ events: 8, receipts: 10, scheduled: 7 }),
        erased({ events: 0, receipts: 0, scheduled: 0 }),
        ...purges([0, 0, 0, 0, 0]),
      ],
      alertedAfterTheErase: ["expired raised"],
      alertRunsAfterTheErase: [
        { seq: 6, outcome: "ok" },
        { seq: 7, outcome: "ok" },
      ],
      state: ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }),
      residue: noResidue,
    });
  }),
});

const raisesALostAlertAgain = scenario({
  title: "raises the expiry alert again when its first raise landed but its answer was lost",
  world: "faults",
  body: Effect.gen(function* () {
    const userId = RetentionWorld.users.crashAfterAlert;

    yield* openCase(userId);
    const state = yield* untilState({ userId, reached: Predicate.isTagged("NotStarted"), within: "60 seconds" });
    const records = yield* settledErasure({ userId, count: 2 });

    expect({
      erasing: erasureRuns(records.runs),
      erasures: calls(records.erasures),
      alerted: outcomes(records.alerts),
      state,
    }).toStrictEqual({
      erasing: [
        { seq: 8, held: false, outcome: "failed" },
        { seq: 8, held: false, outcome: "ok" },
      ],
      erasures: [
        erased({ events: 8, receipts: 10, scheduled: 7 }),
        ...purges([0, 0, 0, 0, 0]),
        erased({ events: 0, receipts: 0, scheduled: 0 }),
        ...purges([0, 0, 0, 0, 0]),
      ],
      alerted: ["review raised", "final-notice raised", "expired raised", "expired raised"],
      state: ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }),
    });
  }),
});

const acknowledgesAConfirmedRedelivery = scenario({
  title: "acknowledges a redelivered erasure whose confirmation committed before the crash, erasing nothing more",
  world: "faults",
  body: Effect.gen(function* () {
    const userId = RetentionWorld.users.crashAfterConfirm;
    const driver = yield* ScenarioDriver;

    yield* openCase(userId);
    const state = yield* untilState({ userId, reached: Predicate.isTagged("NotStarted"), within: "40 seconds" });
    const records = yield* settledErasure({ userId, count: 2 });
    const left = yield* driver.residue({ userId, through: 8 });

    expect({
      erasing: erasureRuns(records.runs),
      erasures: calls(records.erasures),
      alerted: outcomes(records.alerts),
      confirmed: handled(records.stored, "ConfirmCaseErased"),
      state,
      residue: left,
    }).toStrictEqual({
      erasing: [
        { seq: 8, held: false, outcome: "crashed" },
        { seq: 8, held: false, outcome: "ok" },
      ],
      erasures: [erased({ events: 8, receipts: 10, scheduled: 7 }), ...purges([0, 0, 0, 0, 0])],
      alerted: ["review raised", "final-notice raised", "expired raised"],
      confirmed: [{ version: 8, outbox: [], recorded: ["CaseErased"] }],
      state: ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }),
      residue: noResidue,
    });
  }),
});

// The case that raced on workerd: its order rests on two holds in the world, not on time (case timers arm only after
// CompleteOnboarding commits, and the crashed erase's redelivery waits for `release`).
const repeatsAResolvedErase = scenario({
  title:
    "repeats a resolved erase after a crash, deleting the receipts later no-op commands stored, and a resend records nothing",
  world: "faults",
  body: Effect.gen(function* () {
    const userId = RetentionWorld.users.resolved;
    const target = UserId.make(userId);
    const driver = yield* ScenarioDriver;
    const { api } = driver;

    yield* openCase(userId);
    yield* untilState({ userId, reached: caseOpened, within: "20 seconds" });
    const retried = yield* driver.retry({ userId });
    yield* untilState({ userId, reached: Predicate.isTagged("Completed"), within: "20 seconds" });
    yield* driver.until({
      read: driver.records({ userId }),
      done: (records) => Array.some(erasureRuns(records.runs), (run) => run.outcome === "crashed"),
      within: "40 seconds",
    });

    const startId = yield* makeClientCommandId(target);
    const submitId = yield* makeClientCommandId(target);
    const stopId = yield* makeClientCommandId(target);
    const started = yield* api.StartOnboarding({ userId: target }, { commandId: startId, ...as(userId) });
    const submitted = yield* api.Submit({ userId: target }, { commandId: submitId, ...as(userId) });
    yield* api.StopReminders({ userId: target }, { commandId: stopId, ...as(userId) });

    yield* driver.release({ userId });
    yield* settledErasure({ userId, count: 2 });
    const resent = yield* api.Submit({ userId: target }, { commandId: submitId, ...as(userId) });
    const retriedAfterErase = yield* driver.retry({ userId });
    const state = yield* driver.state({ userId });
    const records = yield* driver.records({ userId });

    expect({
      retried,
      erasing: erasureRuns(records.runs),
      erasures: calls(records.erasures),
      alerted: outcomes(records.alerts),
      noOps: [started.version, submitted.version, submitted.reply.state],
      submits: handled(records.stored, "Submit"),
      resent: [resent.version, resent.reply.state],
      retriedAfterErase,
      state: Predicate.isTagged(state, "Completed") ? [state._tag, state.profile, "case" in state] : state,
    }).toStrictEqual({
      retried: "accepted",
      erasing: [
        { seq: 8, held: false, outcome: "crashed" },
        { seq: 8, held: true, outcome: "ok" },
      ],
      erasures: [
        erased({ events: 8, receipts: 12, scheduled: 0 }),
        ...purges([0, 0, 0, 0, 0]),
        erased({ events: 0, receipts: 3, scheduled: 0 }),
        ...purges([0, 0, 0, 0, 0]),
      ],
      alerted: [],
      noOps: [8, 8, "completed"],
      submits: [
        { version: 3, outbox: [], recorded: ["OnboardingSubmitted"] },
        { version: 8, outbox: [], recorded: [] },
        { version: 8, outbox: [], recorded: [] },
      ],
      resent: [8, "completed"],
      retriedAfterErase: "MaintenanceNotApplicable",
      state: ["Completed", profile, false],
    });
  }),
});

/** Every retention scenario in the order both fast and full runners register them. */
export const scenarios: ReadonlyArray<Scenario> = [
  erasesAnExpiredCase,
  purgesAStuckAlert,
  retriesAFailedExpiryAlert,
  letsALateWriteLand,
  sendsNoLateReminder,
  refusesARetryAtExpiry,
  erasesNothingOfANewerCase,
  acknowledgesAVersionZeroErasure,
  convergesAfterACrashedErase,
  raisesALostAlertAgain,
  acknowledgesAConfirmedRedelivery,
  repeatsAResolvedErase,
];
