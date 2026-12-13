import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { expect } from "@effect/vitest";

import { CaseErasureResult } from "@pourover/onboarding/Client/CaseStore.external";
import { ClientOnboardingState } from "@pourover/onboarding/Client/ClientOnboardingState";
import { makeClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { UserId } from "@pourover/onboarding/UserId";

import { ScenarioDriver } from "../ScenarioDriver.ts";
import { type UserRecords, type WorldName, users } from "./RetentionWorld.ts";

/** One scenario, written once: its title, the world it runs in, and its body, which needs only the driver. */
export type Scenario = {
  readonly title: string;
  readonly world: WorldName;
  readonly run: Effect.Effect<void, never, ScenarioDriver>;
};

/** A scenario whose failures, a rejection or a transport error included, fail its case as defects. */
const scenario = <E>(title: string, world: WorldName, body: Effect.Effect<void, E, ScenarioDriver>): Scenario => ({
  title,
  world,
  run: Effect.orDie(body),
});

const as = (userId: string) => ({ headers: { cookie: `session=${userId}` } });

const profile = { displayName: "Sam", countryCode: "MT" } as const;

const HostErased = Schema.TaggedStruct("Erased", {
  counts: Schema.Struct({ events: Schema.Int, receipts: Schema.Int, outbox: Schema.Int, scheduled: Schema.Int }),
});

const HostBehind = Schema.TaggedStruct("Behind", { version: Schema.Int });

const erased = (events: number, receipts: number, scheduled: number) => ({
  call: "eraseHistory",
  result: HostErased.make({ counts: { events, receipts, outbox: 0, scheduled } }),
});

const purgedPolicies = ["AccountWrite", "Reminders", "ReminderDelivery", "AccountCaseRetention", "AccountCaseAlerts"];

const purges = (purged: ReadonlyArray<number>) =>
  Array.map(Array.zip(purgedPolicies, purged), ([policy, count]) => ({
    call: `purgeInbox ${policy}`,
    result: { purged: count },
  }));

const noResidue = Array.map([...purgedPolicies, "CaseErasure"], (policy) => ({ policy, purged: 0 }));

const calls = (erasures: UserRecords["erasures"]) => Array.map(erasures, ({ call, result }) => ({ call, result }));

const outcomes = (raised: UserRecords["alerts"]) => Array.map(raised, ({ stage, outcome }) => `${stage} ${outcome}`);

const handled = (stored: UserRecords["stored"], command: string) =>
  Array.map(
    Array.filter(stored, (entry) => entry.command === command),
    ({ version, outbox, recorded }) => ({ version, outbox, recorded }),
  );

const erasureRuns = (runs: UserRecords["runs"]) =>
  Array.map(
    Array.filter(runs, (run) => run.policy === "CaseErasure"),
    ({ seq, held, outcome }) => ({ seq, held, outcome }),
  );

const caseOpened = (state: ClientOnboardingState) =>
  Predicate.isTagged(state, "Finishing") && Predicate.isTagged(state.accountWrite, "ResolutionRequired");

const untilState = Effect.fnUntraced(function* (
  userId: string,
  reached: (state: ClientOnboardingState) => boolean,
  within: `${number} seconds`,
) {
  const driver = yield* ScenarioDriver;

  return yield* driver.until({ read: driver.state({ userId }), done: reached, within });
});

/** Waits until the client's progress View reads NotStarted, which it does once the erase is confirmed. */
const untilStarted = Effect.fnUntraced(function* (userId: string, within: `${number} seconds`) {
  const driver = yield* ScenarioDriver;

  return yield* driver.until({
    read: driver.api.ClientProgress.get(UserId.make(userId), as(userId)),
    done: Predicate.isTagged("NotStarted"),
    within,
  });
});

/** Waits until `count` CaseErasure runs ended and every one that succeeded was acknowledged. */
const settledErasure = Effect.fnUntraced(function* (userId: string, count: number) {
  const driver = yield* ScenarioDriver;

  return yield* driver.until({
    read: driver.records({ userId }),
    done: ({ runs }) => {
      const erasing = Array.filter(runs, (run) => run.policy === "CaseErasure");

      return (
        erasing.length >= count &&
        Array.every(erasing, ({ outcome, acknowledged }) => (outcome === "ok" ? acknowledged : outcome !== "running"))
      );
    },
    within: "60 seconds",
  });
});

/** Sends each step as its client, letting the work each commit handed on run before the next. */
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

const erasesAnExpiredCase = scenario(
  "erases an expired case through its expiry event, keeps the stopped reminders, and starts again at the next seq",
  "retention",
  Effect.gen(function* () {
    const userId = users.sam;
    const target = UserId.make(userId);
    const driver = yield* ScenarioDriver;
    const { api } = driver;

    yield* openCase(userId);
    const erasedState = yield* untilStarted(userId, "40 seconds");

    const afterErase = yield* settledErasure(userId, 1);
    const retryAfterExpiry = yield* driver.retry({ userId });

    const restarted = yield* api.StartOnboarding({ userId: target }, as(userId));
    yield* driver.settle;

    const state = yield* api.ClientProgress.get(target, {
      atLeast: { stream: restarted.stream, version: restarted.version },
      ...as(userId),
    });

    const afterRestart = yield* driver.records({ userId });

    const entryOf = (stored: UserRecords["stored"], command: string) =>
      Option.map(
        Array.findLast(stored, (entry) => entry.command === command),
        ({ version, events, receipts, scheduled }) => ({ command, version, events, receipts, scheduled }),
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
      erasures: [erased(8, 8, 9), ...purges([0, 0, 0, 0, 0])],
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
);

const purgesAStuckAlert = scenario(
  "purges the undelivered rows a stuck review alert holds through the expiry, and still raises the expiry alert",
  "retention",
  Effect.gen(function* () {
    const userId = users.stuck;

    yield* openCase(userId);
    yield* untilStarted(userId, "40 seconds");
    const { erasures, alerts } = yield* settledErasure(userId, 1);
    const erasedAt = erasures[0]?.step ?? Infinity;

    const raised = (when: (step: number) => boolean) =>
      Array.dedupe(
        Array.map(
          Array.filter(alerts, ({ step }) => when(step)),
          ({ stage, outcome }) => `${stage} ${outcome}`,
        ),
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
);

const retriesAFailedExpiryAlert = scenario(
  "retries an expiry alert whose first raise fails after the erase, raising it at least once before the erase is confirmed",
  "retention",
  Effect.gen(function* () {
    const userId = users.flaky;

    yield* openCase(userId);
    const erasedState = yield* untilStarted(userId, "90 seconds");
    const records = yield* settledErasure(userId, 2);

    expect({
      erased: erasedState?._tag ?? null,
      alerted: outcomes(records.alerts),
      erases: Array.map(
        Array.filter(records.erasures, ({ call }) => call === "eraseHistory"),
        ({ result }) => result,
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
);

const letsALateWriteLand = scenario(
  "lets an account write that lands after expiry mark the account, records nothing from it, and still erases the case",
  "faults",
  Effect.gen(function* () {
    const userId = users.heldWrite;
    const driver = yield* ScenarioDriver;

    yield* openCase(userId);
    yield* untilState(userId, caseOpened, "20 seconds");
    const retried = yield* driver.retry({ userId });
    const state = yield* untilState(userId, Predicate.isTagged("NotStarted"), "40 seconds");
    const records = yield* settledErasure(userId, 1);
    const left = yield* driver.residue({ userId, through: 9 });

    const [, late] = records.writes;
    const erasedAt = records.erasures[0]?.step ?? 0;

    const erasingAt = Array.findFirst(records.runs, ({ policy }) => policy === "CaseErasure").pipe(
      Option.map(({ startedAt }) => startedAt),
      Option.getOrElse(() => Infinity),
    );

    expect({
      retried,
      written: Array.map(records.writes, ({ outcome }) => outcome),
      landedAfterTheExpiryCommitted: (late?.endedAt ?? 0) > erasingAt,
      landedBeforeTheErase: (late?.endedAt ?? Infinity) < erasedAt,
      decided: Array.filter(
        Array.map(records.stored, ({ command }) => command),
        (command) => ["ExpireAccountCase", "CompleteOnboarding", "ConfirmCaseErased"].includes(command),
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
      erasures: [erased(9, 12, 8), ...purges([0, 0, 0, 0, 0])],
      alerted: ["review raised", "final-notice raised", "expired raised"],
      state: ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }),
      residue: noResidue,
    });
  }),
);

const sendsNoLateReminder = scenario(
  "sends no mail for a reminder a drain already listed when the erase deleted its row",
  "faults",
  Effect.gen(function* () {
    const userId = users.lateMail;
    const target = UserId.make(userId);
    const driver = yield* ScenarioDriver;
    const { api } = driver;

    yield* api.SaveProfile({ userId: target, profile }, as(userId));
    yield* api.AcceptTerms({ userId: target }, as(userId));
    yield* driver.until({
      read: driver.records({ userId }),
      done: ({ runs }) => Array.some(runs, (run) => run.policy === "ReminderDelivery" && run.held),
      within: "20 seconds",
    });
    yield* api.Submit({ userId: target }, as(userId));
    const state = yield* untilState(userId, Predicate.isTagged("NotStarted"), "40 seconds");

    const records = yield* driver.until({
      read: driver.records({ userId }),
      done: ({ runs }) => Array.some(runs, (run) => run.policy === "ReminderDelivery" && run.outcome === "ok"),
      within: "20 seconds",
    });

    const purgedAt = Array.findFirst(records.erasures, ({ call }) => call === "purgeInbox ReminderDelivery").pipe(
      Option.map(({ step }) => step),
      Option.getOrElse(() => Infinity),
    );

    expect({
      reminders: Array.map(
        Array.filter(records.runs, (run) => run.policy === "ReminderDelivery"),
        ({ seq, tag, held, outcome, ranAt }) => ({
          seq,
          tag,
          held,
          outcome,
          ranAfterThePurge: (ranAt ?? 0) > purgedAt,
        }),
      ),
      erasures: calls(records.erasures),
      sent: records.mail,
      state,
    }).toStrictEqual({
      reminders: [{ seq: 3, tag: "ReminderDue", held: true, outcome: "ok", ranAfterThePurge: true }],
      erasures: [erased(8, 9, 7), ...purges([0, 0, 1, 0, 0])],
      sent: [],
      state: ClientOnboardingState.cases.NotStarted.make({ reminders: "active" }),
    });
  }),
);

const refusesARetryAtExpiry = scenario(
  "refuses a maintenance retry while the case is expired and after it is erased",
  "faults",
  Effect.gen(function* () {
    const userId = users.retryAtExpiry;
    const driver = yield* ScenarioDriver;

    yield* openCase(userId);
    const expired = yield* untilState(userId, Predicate.isTagged("Expired"), "40 seconds");
    const whileExpired = yield* driver.retry({ userId });
    yield* driver.release({ userId });
    const state = yield* untilState(userId, Predicate.isTagged("NotStarted"), "20 seconds");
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
);

const erasesNothingOfANewerCase = scenario(
  "erases nothing of a newer case when the old case's erasure is redelivered after the user started again",
  "faults",
  Effect.gen(function* () {
    const userId = users.restart;
    const target = UserId.make(userId);
    const driver = yield* ScenarioDriver;
    const { api } = driver;

    yield* openCase(userId);
    yield* untilState(userId, Predicate.isTagged("NotStarted"), "40 seconds");
    yield* driver.until({
      read: driver.records({ userId }),
      done: ({ runs }) => Array.some(erasureRuns(runs), ({ held }) => held),
      within: "30 seconds",
    });

    yield* api.StartOnboarding({ userId: target }, as(userId));
    yield* api.SaveProfile({ userId: target, profile }, as(userId));
    yield* api.AcceptTerms({ userId: target }, as(userId));
    yield* api.Submit({ userId: target }, as(userId));

    const state = yield* untilState(
      userId,
      (current) => Predicate.isTagged(current, "NotStarted") && current.reminders === "stopped",
      "60 seconds",
    );

    const records = yield* settledErasure(userId, 3);
    const [, redelivery] = Array.filter(records.runs, ({ policy }) => policy === "CaseErasure");
    const [, newerCaseArmed] = records.armedExpiries;

    expect({
      armed: Array.map(records.armedExpiries, ({ commandId }) => commandId),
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
      erasures: [erased(8, 10, 7), ...purges([0, 0, 0, 0, 0]), erased(9, 12, 10), ...purges([0, 0, 0, 0, 0])],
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
);

const acknowledgesAVersionZeroErasure = scenario(
  "acknowledges an erasure delivered to an object that never wrote, and the store answers Behind there",
  "faults",
  Effect.gen(function* () {
    const userId = users.versionZero;
    const driver = yield* ScenarioDriver;

    yield* driver.deliverToVersionZero({ userId });
    const delivered = yield* settledErasure(userId, 1);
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
);

const convergesAfterACrashedErase = scenario(
  "converges after a crash between the history erase and the inbox purges, raising the expiry alert once",
  "faults",
  Effect.gen(function* () {
    const userId = users.crashAfterErase;
    const driver = yield* ScenarioDriver;

    yield* openCase(userId);
    const state = yield* untilState(userId, Predicate.isTagged("NotStarted"), "60 seconds");
    const records = yield* settledErasure(userId, 2);
    const left = yield* driver.residue({ userId, through: 8 });
    const erasedAt = records.erasures[0]?.step ?? Infinity;

    expect({
      erasing: erasureRuns(records.runs),
      erasures: calls(records.erasures),
      alertedAfterTheErase: outcomes(Array.filter(records.alerts, ({ step }) => step > erasedAt)),
      alertRunsAfterTheErase: Array.map(
        Array.filter(records.runs, (run) => run.policy === "AccountCaseAlerts" && run.startedAt > erasedAt),
        ({ seq, outcome }) => ({ seq, outcome }),
      ),
      state,
      residue: left,
    }).toStrictEqual({
      erasing: [
        { seq: 8, held: false, outcome: "failed" },
        { seq: 8, held: false, outcome: "ok" },
      ],
      erasures: [erased(8, 10, 7), erased(0, 0, 0), ...purges([0, 0, 0, 0, 0])],
      alertedAfterTheErase: ["expired raised"],
      alertRunsAfterTheErase: [
        { seq: 6, outcome: "ok" },
        { seq: 7, outcome: "ok" },
      ],
      state: ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }),
      residue: noResidue,
    });
  }),
);

const raisesALostAlertAgain = scenario(
  "raises the expiry alert again when its first raise landed but its answer was lost",
  "faults",
  Effect.gen(function* () {
    const userId = users.crashAfterAlert;

    yield* openCase(userId);
    const state = yield* untilState(userId, Predicate.isTagged("NotStarted"), "60 seconds");
    const records = yield* settledErasure(userId, 2);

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
      erasures: [erased(8, 10, 7), ...purges([0, 0, 0, 0, 0]), erased(0, 0, 0), ...purges([0, 0, 0, 0, 0])],
      alerted: ["review raised", "final-notice raised", "expired raised", "expired raised"],
      state: ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }),
    });
  }),
);

const acknowledgesAConfirmedRedelivery = scenario(
  "acknowledges a redelivered erasure whose confirmation committed before the crash, erasing nothing more",
  "faults",
  Effect.gen(function* () {
    const userId = users.crashAfterConfirm;
    const driver = yield* ScenarioDriver;

    yield* openCase(userId);
    const state = yield* untilState(userId, Predicate.isTagged("NotStarted"), "40 seconds");
    const records = yield* settledErasure(userId, 2);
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
      erasures: [erased(8, 10, 7), ...purges([0, 0, 0, 0, 0])],
      alerted: ["review raised", "final-notice raised", "expired raised"],
      confirmed: [{ version: 8, outbox: [], recorded: ["CaseErased"] }],
      state: ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }),
      residue: noResidue,
    });
  }),
);

/**
 * The case that raced on workerd. Its order rests on two holds in the world, not on time: the case's timers arm only
 * after CompleteOnboarding committed, and the crashed erase's redelivery waits for `release`.
 */
const repeatsAResolvedErase = scenario(
  "repeats a resolved erase after a crash, deleting the receipts later no-op commands stored, and a resend records nothing",
  "faults",
  Effect.gen(function* () {
    const userId = users.resolved;
    const target = UserId.make(userId);
    const driver = yield* ScenarioDriver;
    const { api } = driver;

    yield* openCase(userId);
    yield* untilState(userId, caseOpened, "20 seconds");
    const retried = yield* driver.retry({ userId });
    yield* untilState(userId, Predicate.isTagged("Completed"), "20 seconds");
    yield* driver.until({
      read: driver.records({ userId }),
      done: ({ runs }) => Array.some(erasureRuns(runs), ({ outcome }) => outcome === "crashed"),
      within: "40 seconds",
    });

    const startId = yield* makeClientCommandId(target);
    const submitId = yield* makeClientCommandId(target);
    const stopId = yield* makeClientCommandId(target);
    const started = yield* api.StartOnboarding({ userId: target }, { commandId: startId, ...as(userId) });
    const submitted = yield* api.Submit({ userId: target }, { commandId: submitId, ...as(userId) });
    yield* api.StopReminders({ userId: target }, { commandId: stopId, ...as(userId) });

    yield* driver.release({ userId });
    yield* settledErasure(userId, 2);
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
      erasures: [erased(8, 12, 0), ...purges([0, 0, 0, 0, 0]), erased(0, 3, 0), ...purges([0, 0, 0, 0, 0])],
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
);

/** Every retention scenario, in the order both modes register them. */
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
