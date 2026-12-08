import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as LogLevel from "effect/LogLevel";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as References from "effect/References";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";

import { DurableObjectState } from "@alchemy.run/cloudflare/Workers/DurableObjectState";
import { describe, expect, it } from "@effect/vitest";

import { AccountNotWritable, AccountStatus, AccountUpdateFailed } from "@pourover/onboarding/AccountStatus.external";
import { accountCaseTimings } from "@pourover/onboarding/Client/AccountCase";
import type { AccountResolution } from "@pourover/onboarding/Client/AccountResolutionAuthority.context";
import { CaseStore } from "@pourover/onboarding/Client/CaseStore.external";
import { ClientOnboarding } from "@pourover/onboarding/Client/ClientOnboarding.aggregate";
import { DeliveryDeadline } from "@pourover/onboarding/Client/DeliveryDeadline";
import { ReminderMail, ReminderMailUnavailable } from "@pourover/onboarding/Client/ReminderMail.external";
import { ReminderOffsets } from "@pourover/onboarding/Client/ReminderOffsets";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

import { ActorLookup } from "../../src/auth/ActorLookup.ts";
import { AccountCaseAlertLive } from "../../src/onboarding/AccountCaseAlert.ts";
import { composeOnboarding } from "../../src/onboarding/composeOnboarding.ts";
import {
  HostClock,
  type HostOptions,
  HostProcess,
  HostQueues,
  type HostQueuesService,
  type HostedObject,
  type QueueState,
  layer as inProcessCloudflare,
  layerHost,
  layerPlatform,
  layerWith,
} from "./InProcessCloudflare.ts";

const sam = UserId.make("u-sam");

const october27 = DateTime.makeUnsafe("2026-10-27T09:00:00.000Z");

const asSam = { headers: { cookie: "session=u-sam" } };

/** The AccountWrite policy's object for Sam's workflow: an unkeyed policy is named by its source stream. */
const accountWritePolicy = "Onboarding.Domain/Onboarding.AccountWritePolicy/ClientOnboarding/u-sam";

/** Sam's aggregate, which holds the workflow's scheduled commands. */
const samsAggregate = "Onboarding.Domain/Onboarding.ClientOnboardingAggregate/u-sam";

/** The ReminderDelivery policy's object for Sam's workflow. */
const reminderDeliveryPolicy = "Onboarding.Domain/Onboarding.ReminderDeliveryPolicy/ClientOnboarding/u-sam";

/** One account write: what it does to the host as it starts, how long it takes on the virtual clock, and how it ends. */
interface Write {
  readonly during?: (queues: HostQueuesService) => Effect.Effect<void>;
  readonly holdFor: number;
  readonly outcome: "failed" | "unwritable" | "ok";
}

/** An attempt as the test reads it: when it started and how long it took, after Submit. */
interface Attempt {
  readonly at: number;
  readonly held: number;
  readonly outcome: "failed" | "unwritable" | "ok";
}

/** One reminder send: when it started, under which key, how it ended, and its inbox drain's rows as it started. */
interface Delivery {
  readonly at: number;
  readonly deliveryKey: string;
  readonly outcome: "failed" | "ok";
  readonly drains: QueueState["drains"];
}

/** A queue's state with every time in it counted from `from`, and its drains without their random versions. */
const timedFrom = (from: number, { lease, alarm, drains, rows, seen }: QueueState) => ({
  lease: Predicate.isNumber(lease)
    ? lease - from
    : lease === null || Predicate.isString(lease)
      ? lease
      : { owner: lease.owner, expiresAt: lease.expiresAt - from },
  alarm: alarm === null ? null : alarm - from,
  drains: Array.map(drains, ({ runAt, retryAt, attempts }) => ({
    runAt: runAt - from,
    retryAt: retryAt === null ? null : retryAt - from,
    attempts,
  })),
  rows,
  seen,
});

const quickFailure: Write = { holdFor: 0, outcome: "failed" };

const slowFailure: Write = { holdFor: 12_000, outcome: "failed" };

/** An account write that follows `script`, one write per attempt, then succeeds at once. */
const scriptedAccountStatus = (script: ReadonlyArray<Write>, attempts: Ref.Ref<ReadonlyArray<Attempt>>) =>
  AccountStatus.toLayer(
    Effect.gen(function* () {
      const started = yield* Ref.make(0);
      const queues = yield* HostQueues;

      return {
        deleteAuthUser: () => Effect.die("no account is deleted here"),
        markOnboarded: Effect.fnUntraced(function* () {
          const at = yield* Clock.currentTimeMillis;
          const ordinal = yield* Ref.getAndUpdate(started, (count) => count + 1);

          const write = script[ordinal] ?? { holdFor: 0, outcome: "ok" };

          if (write.during !== undefined) {
            yield* write.during(queues);
          }

          // oxlint-disable-next-line eslint/no-restricted-properties -- a virtual hold: the in-process host's Clock is a TestClock, so this sleep waits for HostClock, not real time
          yield* Effect.sleep(write.holdFor);
          const endedAt = yield* Clock.currentTimeMillis;
          yield* Ref.update(attempts, Array.append({ at, held: endedAt - at, outcome: write.outcome }));

          return yield* Match.value(write.outcome).pipe(
            Match.when("failed", () => Effect.fail(AccountUpdateFailed.make({}))),
            Match.when("unwritable", () => Effect.fail(AccountNotWritable.make({ reason: "missing-user" }))),
            Match.when("ok", () => Effect.void),
            Match.exhaustive,
          );
        }),
      };
    }),
  );

const adapters = Layer.mergeAll(
  Layer.succeed(ActorLookup, {
    getActor: ({ cookie }) =>
      Effect.succeed(
        cookie === "session=u-sam" ? ({ userId: "u-sam", role: "client", status: "created" } as const) : null,
      ),
  }),
  ReminderOffsets.layer,
  AccountCaseAlertLive,
  ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void })),
  CaseStore.toLayer(
    Effect.succeed({
      erase: () => Effect.die("no account case expires here"),
      eraseDeletion: () => Effect.die("no account is deleted here"),
      eraseChurn: () => Effect.die("no workflow expires here"),
    }),
  ),
);

/**
 * Runs `body` in a world of its own: the onboarding model on the in-process host, with `script` as its account write
 * and `replacing`, when given, in place of the adapters it names.
 */
const inOwnWorld = <A, E, R, ROut = never>(
  body: Effect.Effect<A, E, R>,
  world: {
    readonly script: ReadonlyArray<Write>;
    readonly attempts: Ref.Ref<ReadonlyArray<Attempt>>;
    readonly host: HostOptions;
    readonly replacing?: Layer.Layer<ROut, never, HostQueues>;
    readonly accountResolution?: AccountResolution;
  },
) =>
  body.pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- each case is its own entry point: it builds its own world around its own scripted account write
    Effect.provide(
      composeOnboarding(world.accountResolution ?? "retry", accountCaseTimings).pipe(
        Layer.provide(
          Layer.mergeAll(adapters, scriptedAccountStatus(world.script, world.attempts), world.replacing ?? Layer.empty),
        ),
        Layer.provideMerge(layerWith(world.host)),
      ),
    ),
  );

/**
 * Sam saves a profile, accepts the terms and submits once on the in-process Cloudflare host, from `from` when given,
 * then waits `for` of virtual time. Returns Submit's reply, the account write attempts relative to Submit, and the
 * workflow's state at the end.
 */
const submitOnce = Effect.fnUntraced(function* (
  script: ReadonlyArray<Write>,
  wait: { readonly from?: DateTime.Utc; readonly for: number },
  host: HostOptions = {},
) {
  const attempts = yield* Ref.make<ReadonlyArray<Attempt>>([]);

  return yield* inOwnWorld(
    Effect.gen(function* () {
      const clock = yield* HostClock;
      const api = yield* ClientOnboardingApi.clientInProcess;
      const onboardings = yield* ClientOnboarding;

      if (wait.from !== undefined) {
        yield* clock.advanceTo({ at: wait.from });
      }

      yield* api.SaveProfile({ userId: sam, profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
      yield* api.AcceptTerms({ userId: sam }, asSam);
      const submittedAt = yield* Clock.currentTimeMillis;
      const submitted = yield* api.Submit({ userId: sam }, asSam);
      yield* clock.advanceBy({ duration: wait.for });

      const recorded = yield* Ref.get(attempts);
      const state = yield* onboardings.get(sam);

      return {
        reply: submitted.reply.state,
        attempts: Array.map(
          Array.sortWith(recorded, (attempt) => attempt.at, Order.Number),
          (attempt) => ({
            ...attempt,
            at: attempt.at - submittedAt,
          }),
        ),
        state: state._tag,
      };
    }),
    { script, attempts, host },
  );
});

/** Settles on the next macrotask, which the host neither runs nor counts: a stream that closes then. */
const nextMacrotask = () =>
  new ReadableStream({
    start: (controller) => {
      setImmediate(() => controller.close());
    },
  })
    .getReader()
    .closed.then(() => undefined);

/** A gated section's body that stays pending until `release`: a stream that closes then. */
const heldSection = () => {
  const controllers: globalThis.Array<ReadableStreamDefaultController> = [];
  const stream = new ReadableStream({ start: (controller) => void controllers.push(controller) });

  return {
    held: stream.getReader().closed.then(() => undefined),
    release: () => Array.forEach(controllers, (controller) => controller.close()),
  };
};

/** The message a case died with, or "at rest" when it ended without dying. */
const endedWith = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.as("at rest"),
    Effect.catchDefect((defect) => Effect.succeed(Predicate.isError(defect) ? defect.message : "not an Error")),
  );

/**
 * Sam saves a profile and the host settles; then `act` runs on Sam's aggregate, and the case ends, after one more
 * settle when `settleAfter` is set.
 */
const endedAfterSave = Effect.fnUntraced(function* (
  act: (aggregate: HostedObject) => void,
  { settleAfter }: { readonly settleAfter: boolean } = { settleAfter: false },
) {
  const objects = new Map<string, HostedObject>();
  const attempts = yield* Ref.make<ReadonlyArray<Attempt>>([]);

  return yield* endedWith(
    inOwnWorld(
      Effect.gen(function* () {
        const api = yield* ClientOnboardingApi.clientInProcess;
        const clock = yield* HostClock;
        yield* api.SaveProfile({ userId: sam, profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
        yield* clock.settle;
        const aggregate = objects.get("Onboarding.Domain/Onboarding.ClientOnboardingAggregate/u-sam");

        if (aggregate !== undefined) {
          act(aggregate);
        }

        if (settleAfter) {
          yield* clock.settle;
        }
      }),
      { script: [], attempts, host: { onObject: (object) => void objects.set(object.id, object) } },
    ),
  );
});

describe("InProcessCloudflare", () => {
  it.effect(
    "fast: the drain's callback retries a failed write 2 s, then 4 s, after each failure, and one Submit completes",
    () =>
      Effect.gen(function* () {
        const result = yield* submitOnce([quickFailure, quickFailure], { from: october27, for: 180_000 });

        // Each hop is an alarm 1 ms after the commit that staged it (DurableObjectAlarmStorage.ts:118-119 in alchemy's
        // src/Workers/Workerd): the outbox drain at 1 ms, the policy's at 2 ms. A failed callback is retried from 2 s,
        // doubling (defaultRetryPolicy, AlarmCallback.ts:41-51 there).
        expect(result).toStrictEqual({
          reply: "finishing",
          attempts: [
            { at: 2, held: 0, outcome: "failed" },
            { at: 2_002, held: 0, outcome: "failed" },
            { at: 6_002, held: 0, outcome: "ok" },
          ],
          state: "Completed",
        });
      }),
  );

  it.effect(
    "slow: a write that outlives its callback's 2 s recovery wake runs once, and is retried 2 s after it fails, without a resubmit",
    () =>
      Effect.gen(function* () {
        const atStart = yield* Ref.make<ReadonlyArray<ReturnType<typeof timedFrom>["drains"]>>([]);

        const recordingItsDrain: Write = {
          ...slowFailure,
          during: Effect.fnUntraced(function* (queues) {
            const now = yield* Clock.currentTimeMillis;
            const observed = yield* queues.queueOf({ object: accountWritePolicy, queue: "inbox" });
            yield* Ref.update(atStart, Array.append(timedFrom(now, observed).drains));
          }),
        };

        const result = yield* submitOnce([recordingItsDrain], { from: october27, for: 180_000 });
        const drains = yield* Ref.get(atStart);

        // At the first attempt's start, the drain's callback row is claimed once, with its recovery wake 2 s ahead
        // (dispatchAlarmCallbacks in alchemy src/Workers/Workerd/AlarmCallback.ts). The wake waits for the running pass,
        // as workerd runs one alarm of an object at a time, so the write runs once; its failure moves the retry to 2 s
        // after it ends.
        expect({ ...result, drainsAtFirstStart: drains }).toStrictEqual({
          reply: "finishing",
          attempts: [
            { at: 2, held: 12_000, outcome: "failed" },
            { at: 14_002, held: 0, outcome: "ok" },
          ],
          state: "Completed",
          drainsAtFirstStart: [[{ runAt: 2_000, retryAt: 2_000, attempts: 1 }]],
        });
      }),
  );

  it.effect(
    "overlap: two writes that each outlive the recovery wake fail in turn, each releases its lease, and the retries 2 s and 4 s after them complete the workflow without another Submit",
    () =>
      Effect.gen(function* () {
        const attempts = yield* Ref.make<ReadonlyArray<Attempt>>([]);

        const observed = yield* inOwnWorld(
          Effect.gen(function* () {
            const clock = yield* HostClock;
            const queues = yield* HostQueues;
            const api = yield* ClientOnboardingApi.clientInProcess;
            const onboardings = yield* ClientOnboarding;
            yield* clock.advanceTo({ at: october27 });
            yield* api.SaveProfile({ userId: sam, profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
            yield* api.AcceptTerms({ userId: sam }, asSam);
            const submittedAt = yield* Clock.currentTimeMillis;
            const submitted = yield* api.Submit({ userId: sam }, asSam);

            const queueAt = Effect.fnUntraced(function* (offset: number) {
              yield* clock.advanceTo({ at: DateTime.makeUnsafe(submittedAt + offset) });
              const { lease, alarm, drains } = yield* queues.queueOf({ object: accountWritePolicy, queue: "inbox" });

              if (lease !== null && !Predicate.isNumber(lease)) {
                return yield* Effect.die(new Error("The stored inbox lease is not a number"));
              }

              return {
                at: offset,
                lease: lease === null ? null : lease - submittedAt,
                alarm: alarm === null ? null : alarm - submittedAt,
                drains: Array.map(drains, (drain) => ({
                  runAt: drain.runAt - submittedAt,
                  retryAt: drain.retryAt === null ? null : drain.retryAt - submittedAt,
                  attempts: drain.attempts,
                })),
              };
            });

            const afterFirst = yield* queueAt(13_000);
            const afterSecond = yield* queueAt(28_000);
            yield* clock.advanceTo({ at: DateTime.makeUnsafe(submittedAt + 240_000) });
            const recorded = yield* Ref.get(attempts);
            const state = yield* onboardings.get(sam);

            return {
              reply: submitted.reply.state,
              queue: [afterFirst, afterSecond],
              attempts: Array.map(recorded, (attempt) => ({ ...attempt, at: attempt.at - submittedAt })),
              state: state._tag,
            };
          }),
          { script: [slowFailure, slowFailure], attempts, host: {} },
        );

        // Each write holds 12 s, past the recovery wake its claim set 2 s ahead (dispatchAlarmCallbacks in alchemy
        // src/Workers/Workerd/AlarmCallback.ts), which waits for the running pass. A failed drain releases its lease
        // (queue in @alchemy.run/domain src/DurableObjects.ts, as patched), and the callback's retry is counted from the
        // failure: 2 s after the first claim's, 4 s after the second's (defaultRetryPolicy there).
        expect(observed).toStrictEqual({
          reply: "finishing",
          queue: [
            { at: 13_000, lease: null, alarm: 14_002, drains: [{ runAt: 14_002, retryAt: 14_002, attempts: 1 }] },
            { at: 28_000, lease: null, alarm: 30_002, drains: [{ runAt: 30_002, retryAt: 30_002, attempts: 2 }] },
          ],
          attempts: [
            { at: 2, held: 12_000, outcome: "failed" },
            { at: 14_002, held: 12_000, outcome: "failed" },
            { at: 30_002, held: 0, outcome: "ok" },
          ],
          state: "Completed",
        });
      }),
  );

  it.effect(
    "record: the 2-minute recheck fires at 120 s for an attempt that required resolution, and no write follows it",
    () =>
      Effect.gen(function* () {
        const attempts = yield* Ref.make<ReadonlyArray<Attempt>>([]);

        const observed = yield* inOwnWorld(
          Effect.gen(function* () {
            const clock = yield* HostClock;
            const queues = yield* HostQueues;
            const api = yield* ClientOnboardingApi.clientInProcess;
            const onboardings = yield* ClientOnboarding;
            yield* clock.advanceTo({ at: october27 });
            yield* api.SaveProfile({ userId: sam, profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
            yield* api.AcceptTerms({ userId: sam }, asSam);
            const submittedAt = yield* Clock.currentTimeMillis;
            const submitted = yield* api.Submit({ userId: sam }, asSam);
            const repeated = yield* api.Submit({ userId: sam }, asSam);

            const observedAt = Effect.fnUntraced(function* (offset: number) {
              yield* clock.advanceTo({ at: DateTime.makeUnsafe(submittedAt + offset) });
              const aggregate = yield* queues.queueOf({ object: samsAggregate, queue: "outbox" });
              const policy = yield* queues.queueOf({ object: accountWritePolicy, queue: "inbox" });
              const state = yield* onboardings.get(sam);

              return {
                at: offset,
                aggregateAlarm: aggregate.alarm === null ? null : aggregate.alarm - submittedAt,
                aggregateRows: aggregate.rows,
                policyRows: policy.rows,
                accountWrite: Predicate.isTagged(state, "Finishing")
                  ? `${state.accountWrite._tag} ${state.accountWrite.attempt}`
                  : state._tag,
              };
            });

            const beforeTheRecheck = yield* observedAt(119_999);
            const atTheRecheck = yield* observedAt(120_000);
            const later = yield* observedAt(600_000);
            const recorded = yield* Ref.get(attempts);

            return {
              replies: [submitted.reply.accountWrite, repeated.reply.accountWrite],
              observed: [beforeTheRecheck, atTheRecheck, later],
              attempts: Array.map(recorded, (attempt) => ({ ...attempt, at: attempt.at - submittedAt })),
            };
          }),
          { script: [{ holdFor: 0, outcome: "unwritable" }], attempts, host: {}, accountResolution: "record" },
        );

        // The recheck is due 2 minutes after the event's commit (recheckAfter in
        // packages/onboarding/src/Client/AccountWrite.policy.ts). Once it has fired, the aggregate's next callback is the
        // first reminder, 12 hours after the terms (ReminderOffsets.defaults).
        expect(observed).toStrictEqual({
          replies: ["pending", "pending"],
          observed: [
            {
              at: 119_999,
              aggregateAlarm: 120_000,
              aggregateRows: [],
              policyRows: [],
              accountWrite: "ResolutionRequired 1",
            },
            {
              at: 120_000,
              aggregateAlarm: 43_200_000,
              aggregateRows: [],
              policyRows: [],
              accountWrite: "ResolutionRequired 1",
            },
            {
              at: 600_000,
              aggregateAlarm: 43_200_000,
              aggregateRows: [],
              policyRows: [],
              accountWrite: "ResolutionRequired 1",
            },
          ],
          attempts: [{ at: 2, held: 0, outcome: "unwritable" }],
        });
      }),
  );

  it.effect("starts its clock where Alchemy's alarm scheduler accepts it, so a Submit needs no advance first", () =>
    Effect.gen(function* () {
      const result = yield* submitOnce([quickFailure, quickFailure], { for: 180_000 });

      expect(result).toStrictEqual({
        reply: "finishing",
        attempts: [
          { at: 2, held: 0, outcome: "failed" },
          { at: 2_002, held: 0, outcome: "failed" },
          { at: 6_002, held: 0, outcome: "ok" },
        ],
        state: "Completed",
      });
    }),
  );

  it.effect("fails a case that ends while its account write is still held, naming the work left", () =>
    Effect.gen(function* () {
      const ended = yield* endedWith(submitOnce([slowFailure], { from: october27, for: 5_000 }));

      expect(ended).toMatch(
        /^The test ended with work in flight: [1-9]\d* pending sleeps, 0 pending tasks, 0 unreported defects, 0 held gates, 1 running alarm handlers \(Onboarding\.Domain\/Onboarding\.AccountWritePolicy\/ClientOnboarding\/u-sam\)$/u,
      );
    }),
  );

  it.effect("fails a case whose delivery swallows a storage call the fake fails, which no test planted", () =>
    Effect.gen(function* () {
      const swallowing: Write = {
        ...quickFailure,
        during: () =>
          Effect.serviceOption(DurableObjectState).pipe(
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.die(new Error("The account write ran without its policy's state")),
                onSome: (state) =>
                  Effect.try({
                    try: () => state.raw.storage.sql.exec("SELECT ?", []),
                    catch: () => "swallowed",
                  }).pipe(Effect.ignore),
              }),
            ),
          ),
      };

      const ended = yield* endedWith(submitOnce([swallowing, quickFailure], { from: october27, for: 180_000 }));

      expect(ended).toMatch(/^The fake's native storage sql\.exec failed:\n/u);
    }),
  );

  it.effect(
    "does not report a planted failure of a drain's lease release: the lease stays until it expires, and the next drain completes the workflow",
    () =>
      Effect.gen(function* () {
        const releaseFails: Write = {
          ...quickFailure,
          during: (queues) => queues.failOnce({ object: accountWritePolicy, queue: "inbox", step: "releaseLease" }),
        };

        const result = yield* submitOnce([releaseFails], { from: october27, for: 180_000 });

        // The lease the first drain took at 2 ms stays to its expiry; the retry at 2 s finds it busy and reschedules there.
        expect(result).toStrictEqual({
          reply: "finishing",
          attempts: [
            { at: 2, held: 0, outcome: "failed" },
            { at: 60_002, held: 0, outcome: "ok" },
          ],
          state: "Completed",
        });
      }),
  );

  it.effect("fails a case whose planted fault never fires, naming the object, the queue and the step", () =>
    Effect.gen(function* () {
      const misnamed: Write = {
        ...quickFailure,
        during: (queues) =>
          queues.failOnce({
            object: "Onboarding.Domain/Onboarding.AccountWritePolicy/ClientOnboarding/u-nobody",
            queue: "inbox",
            step: "releaseLease",
          }),
      };

      const ended = yield* endedWith(submitOnce([misnamed], { from: october27, for: 180_000 }));

      expect(ended).toBe(
        "Planted faults that never fired: Onboarding.Domain/Onboarding.AccountWritePolicy/ClientOnboarding/u-nobody inbox releaseLease",
      );
    }),
  );

  it.effect("fails a case that ends while a blockConcurrencyWhile section is still held, naming the object", () =>
    Effect.gen(function* () {
      const ended = yield* endedAfterSave(
        (aggregate) =>
          void aggregate.blockConcurrencyWhile(() =>
            Promise.resolve().then(() => aggregate.blockConcurrencyWhile(() => Promise.resolve())),
          ),
      );

      expect(ended).toBe(
        "The test ended with work in flight: 0 pending sleeps, 0 pending tasks, 0 unreported defects, 1 held gates (Onboarding.Domain/Onboarding.ClientOnboardingAggregate/u-sam)",
      );
    }),
  );

  it.effect("fails a case whose waitUntil work rejects after the last settle, naming the rejection", () =>
    Effect.gen(function* () {
      const ended = yield* endedAfterSave((aggregate) =>
        aggregate.waitUntil(Promise.reject(new Error("the late work broke"))),
      );

      expect(ended).toMatch(
        /^The test ended with work in flight: 0 pending sleeps, 0 pending tasks, 1 unreported defects, 0 held gates\n\nWork handed to waitUntil by Onboarding\.Domain\/Onboarding\.ClientOnboardingAggregate\/u-sam failed:\nError: the late work broke\n {4}at /u,
      );
    }),
  );

  it.effect("fails a case whose waitUntil work never settles, naming the object, without waiting on real time", () =>
    Effect.gen(function* () {
      const ended = yield* endedAfterSave((aggregate) => aggregate.waitUntil(Promise.race<void>([])));

      expect(ended).toBe(
        "Work handed to waitUntil did not settle in 10000 macrotasks: Onboarding.Domain/Onboarding.ClientOnboardingAggregate/u-sam",
      );
    }),
  );
});

/** AccountWrite's delivery deadline raised past the drain's 60 s lease, which its 50 s default stays under. */
const deliveriesOutlastingTheLease = Layer.succeed(DeliveryDeadline, Duration.minutes(2));

/** The queue of Sam's AccountWrite policy at `at`, a time after Submit: its lease and its rows, timed from Submit. */
const accountWriteQueueAt = Effect.fnUntraced(function* (submittedAt: number, at: number) {
  const clock = yield* HostClock;
  const queues = yield* HostQueues;
  yield* clock.advanceTo({ at: DateTime.makeUnsafe(submittedAt + at) });
  const { lease, rows } = yield* queues.queueOf({ object: accountWritePolicy, queue: "inbox" });

  if (lease !== null && !Predicate.isNumber(lease)) {
    return yield* Effect.die(new Error("The stored inbox lease is not a number"));
  }

  return { at, lease: lease === null ? null : lease - submittedAt, rows };
});

/**
 * Sam submits, and again at once when `resubmit` is set, with `script` as the account write. Returns the replies, the
 * versions they reached, Sam's AccountWrite inbox at each time of `observeAt` after the first Submit, timed from it,
 * with the seqs of the deliveries it accepted from Sam's stream, the attempts, and the state at 240 s.
 */
const submitsObserved = Effect.fnUntraced(function* ({
  script,
  resubmit,
  observeAt,
}: {
  readonly script: ReadonlyArray<Write>;
  readonly resubmit: boolean;
  readonly observeAt: ReadonlyArray<number>;
}) {
  const attempts = yield* Ref.make<ReadonlyArray<Attempt>>([]);

  return yield* inOwnWorld(
    Effect.gen(function* () {
      const clock = yield* HostClock;
      const queues = yield* HostQueues;
      const api = yield* ClientOnboardingApi.clientInProcess;
      const onboardings = yield* ClientOnboarding;
      yield* clock.advanceTo({ at: october27 });
      yield* api.SaveProfile({ userId: sam, profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
      yield* api.AcceptTerms({ userId: sam }, asSam);
      const submittedAt = yield* Clock.currentTimeMillis;
      const submit = yield* api.Submit({ userId: sam }, asSam);
      const repeats = yield* resubmit ? Effect.map(api.Submit({ userId: sam }, asSam), Array.of) : Effect.succeed([]);
      const receipts = Array.prepend(repeats, submit);

      const queue = yield* Effect.forEach(
        observeAt,
        Effect.fnUntraced(function* (at) {
          yield* clock.advanceTo({ at: DateTime.makeUnsafe(submittedAt + at) });
          const observed = yield* queues.queueOf({ object: accountWritePolicy, queue: "inbox" });
          const { seen, ...timed } = timedFrom(submittedAt, observed);

          return {
            at,
            ...timed,
            seen: Array.filterMap(seen, ({ source, seq }) =>
              source === "ClientOnboarding/u-sam" ? Result.succeed(seq) : Result.failVoid,
            ),
          };
        }),
        { concurrency: 1 },
      );

      yield* clock.advanceTo({ at: DateTime.makeUnsafe(submittedAt + 240_000) });
      const recorded = yield* Ref.get(attempts);
      const state = yield* onboardings.get(sam);

      return {
        replies: Array.map(receipts, ({ reply }) => reply.state),
        versions: Array.map(receipts, ({ version }) => version),
        queue,
        attempts: Array.map(recorded, (attempt) => ({ ...attempt, at: attempt.at - submittedAt })),
        state: state._tag,
      };
    }),
    { script, attempts, host: {} },
  );
});

describe("InProcessCloudflare redelivery", () => {
  it.effect(
    "takeover: a write that outlives its 60 s lease is not started again while it runs, and acknowledges its own row or releases its own lease, on success or failure",
    () =>
      Effect.gen(function* () {
        const runs = yield* Effect.forEach(
          ["ok", "failed"] as const,
          Effect.fnUntraced(function* (staleOutcome) {
            const attempts = yield* Ref.make<ReadonlyArray<Attempt>>([]);

            return yield* inOwnWorld(
              Effect.gen(function* () {
                const clock = yield* HostClock;
                const api = yield* ClientOnboardingApi.clientInProcess;
                const onboardings = yield* ClientOnboarding;
                yield* clock.advanceTo({ at: october27 });
                yield* api.SaveProfile({ userId: sam, profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
                yield* api.AcceptTerms({ userId: sam }, asSam);
                const submittedAt = yield* Clock.currentTimeMillis;
                const submitted = yield* api.Submit({ userId: sam }, asSam);
                const whileHeld = yield* accountWriteQueueAt(submittedAt, 1_000);
                const pastTheLease = yield* accountWriteQueueAt(submittedAt, 61_000);
                const afterTheHolder = yield* accountWriteQueueAt(submittedAt, 76_000);
                const afterTheRetry = yield* accountWriteQueueAt(submittedAt, 103_000);
                yield* clock.advanceTo({ at: DateTime.makeUnsafe(submittedAt + 240_000) });
                const recorded = yield* Ref.get(attempts);
                const state = yield* onboardings.get(sam);

                return {
                  staleOutcome,
                  reply: submitted.reply.state,
                  queue: [whileHeld, pastTheLease, afterTheHolder, afterTheRetry],
                  attempts: Array.map(recorded, (attempt) => ({ ...attempt, at: attempt.at - submittedAt })),
                  state: state._tag,
                };
              }),
              {
                script: [
                  { holdFor: 75_000, outcome: staleOutcome },
                  { holdFor: 25_000, outcome: "ok" },
                ],
                attempts,
                host: {},
                replacing: deliveriesOutlastingTheLease,
              },
            );
          }),
          { concurrency: 1 },
        );

        // The drain took the 60 s lease at 2 ms (LEASE_MS in @alchemy.run/domain src/DurableObjects.ts). Its recovery
        // wake falls due at 2 s and the lease expires at 60 s, but no second drain starts: workerd runs one alarm of an
        // object at a time, and a queue drains only from its callback. The holder still holds the lease it took, so it
        // acknowledges its row on success, or releases the lease on failure, whose retry runs 2 s later.
        expect(runs).toStrictEqual([
          {
            staleOutcome: "ok",
            reply: "finishing",
            queue: [
              { at: 1_000, lease: 60_002, rows: [1] },
              { at: 61_000, lease: 60_002, rows: [1] },
              { at: 76_000, lease: null, rows: [] },
              { at: 103_000, lease: null, rows: [] },
            ],
            attempts: [{ at: 2, held: 75_000, outcome: "ok" }],
            state: "Completed",
          },
          {
            staleOutcome: "failed",
            reply: "finishing",
            queue: [
              { at: 1_000, lease: 60_002, rows: [1] },
              { at: 61_000, lease: 60_002, rows: [1] },
              { at: 76_000, lease: null, rows: [1] },
              { at: 103_000, lease: null, rows: [] },
            ],
            attempts: [
              { at: 2, held: 75_000, outcome: "failed" },
              { at: 77_002, held: 25_000, outcome: "ok" },
            ],
            state: "Completed",
          },
        ]);
      }),
  );

  it.effect(
    "stale owner: a drain whose lease was taken acknowledges no further row, before its first row or after an acknowledgement",
    () =>
      Effect.gen(function* () {
        const successorAt =
          (step: "listRows" | "acknowledgeRow", when: "before" | "after") => (queues: HostQueuesService) =>
            Effect.gen(function* () {
              const now = yield* Clock.currentTimeMillis;
              yield* queues.writeLeaseOnce({
                object: accountWritePolicy,
                queue: "inbox",
                step,
                when,
                lease: now + 30_000,
              });
            });

        const leaseAndRows = ({ queue, ...run }: Effect.Success<ReturnType<typeof submitsObserved>>) => ({
          ...run,
          queue: Array.map(queue, ({ at, lease, rows, seen }) => ({ at, lease, rows, seen })),
        });

        const first = yield* submitsObserved({
          script: [{ ...quickFailure, during: successorAt("listRows", "before") }],
          resubmit: false,
          observeAt: [10_000],
        });

        const next = yield* submitsObserved({
          script: [
            { holdFor: 3_000, outcome: "failed" },
            { holdFor: 0, outcome: "ok", during: successorAt("acknowledgeRow", "after") },
          ],
          resubmit: true,
          observeAt: [11_000, 55_000],
        });

        // The first drain's attempt fails at once. Its retry at 2 s takes the lease, and then finds the successor's, to
        // 30 s, as it lists its rows: it starts none and stops, scheduling nothing, so the row waits for the lease's
        // holder (queue in @alchemy.run/domain src/DurableObjects.ts, as patched). No drain holds it here, so the
        // 2-minute recheck's delivery drains it (recheckAfter in packages/onboarding/src/Client/AccountWrite.policy.ts).
        // In the next, the retry's attempt succeeds on the first Submit's row and loses the lease, to 35 s, as it
        // acknowledges it; the repeated Submit's row stays for the lease's holder.
        expect({ first: leaseAndRows(first), next: leaseAndRows(next) }).toStrictEqual({
          first: {
            replies: ["finishing"],
            versions: [3],
            queue: [{ at: 10_000, lease: 30_002, rows: [1], seen: [3] }],
            attempts: [
              { at: 2, held: 0, outcome: "failed" },
              { at: 120_002, held: 0, outcome: "ok" },
            ],
            state: "Completed",
          },
          next: {
            replies: ["finishing", "finishing"],
            versions: [3, 4],
            queue: [
              { at: 11_000, lease: 35_002, rows: [2], seen: [3, 4] },
              { at: 55_000, lease: 35_002, rows: [2], seen: [3, 4] },
            ],
            attempts: [
              { at: 2, held: 3_000, outcome: "failed" },
              { at: 5_002, held: 0, outcome: "ok" },
            ],
            state: "Completed",
          },
        });
      }),
  );

  it.effect(
    "stored leases and storage faults: a foreign lease waits out its expiry, a corrupt one stops the queue with its wake, a refused reschedule keeps its next retry, and a failed release keeps the lease until it expires",
    () =>
      Effect.gen(function* () {
        const storing =
          (lease: (now: number) => number | { readonly owner: string; readonly expiresAt: number } | string) =>
          (queues: HostQueuesService) =>
            Effect.flatMap(Clock.currentTimeMillis, (now) =>
              queues.writeLease({ object: accountWritePolicy, queue: "inbox", lease: lease(now) }),
            );

        const failing = (step: "releaseLease" | "rescheduleDrain") => (queues: HostQueuesService) =>
          queues.failOnce({ object: accountWritePolicy, queue: "inbox", step });

        const runs = yield* Effect.forEach(
          [
            { script: [{ ...quickFailure, during: storing((now) => now + 30_000) }], observeAt: [1_000] },
            {
              script: [
                {
                  ...quickFailure,
                  during: storing((now) => ({ owner: "fixture-successor", expiresAt: now + 30_000 })),
                },
              ],
              observeAt: [1_000],
            },
            { script: [{ ...quickFailure, during: failing("releaseLease") }], observeAt: [1_000] },
            { script: [{ ...quickFailure, during: storing(() => "fixture-corrupt-lease") }], observeAt: [55_000] },
            {
              script: [
                {
                  ...quickFailure,
                  during: (queues: HostQueuesService) =>
                    Effect.andThen(storing((now) => now + 30_000)(queues), failing("rescheduleDrain")(queues)),
                },
              ],
              observeAt: [3_000, 7_000],
            },
          ],
          ({ script, observeAt }) => submitsObserved({ script, resubmit: false, observeAt }),
          { concurrency: 1 },
        );

        const [numeric, structured, releaseFails, corrupt, refused] = runs;

        // Each attempt writes the lease or plants the fault as it starts, after its drain took the 60 s lease at 2 ms.
        // A failed drain releases only its own lease, and its callback retries 2 s after the failure, then 4 s, 8 s,
        // 16 s (defaultRetryPolicy in alchemy src/Workers/Workerd/AlarmCallback.ts). A retry that finds another lease
        // reschedules at its expiry, the later of that and the retry its claim set. A corrupt lease fails every drain,
        // so the row stays and the callback keeps backing off. A refused reschedule fails the callback, which keeps its
        // next retry, 4 s later, and reschedules then.
        const foreign = (lease: number | { readonly owner: string; readonly expiresAt: number }) => ({
          replies: ["finishing"],
          versions: [3],
          queue: [
            {
              at: 1_000,
              lease,
              alarm: 2_002,
              drains: [{ runAt: 2_002, retryAt: 2_002, attempts: 1 }],
              rows: [1],
              seen: [3],
            },
          ],
          attempts: [
            { at: 2, held: 0, outcome: "failed" },
            { at: 30_002, held: 0, outcome: "ok" },
          ],
          state: "Completed",
        });

        expect({ numeric, structured, releaseFails, corrupt, refused }).toStrictEqual({
          numeric: foreign(30_002),
          structured: foreign({ owner: "fixture-successor", expiresAt: 30_002 }),
          releaseFails: {
            replies: ["finishing"],
            versions: [3],
            queue: [
              {
                at: 1_000,
                lease: 60_002,
                alarm: 2_002,
                drains: [{ runAt: 2_002, retryAt: 2_002, attempts: 1 }],
                rows: [1],
                seen: [3],
              },
            ],
            attempts: [
              { at: 2, held: 0, outcome: "failed" },
              { at: 60_002, held: 0, outcome: "ok" },
            ],
            state: "Completed",
          },
          corrupt: {
            replies: ["finishing"],
            versions: [3],
            queue: [
              {
                at: 55_000,
                lease: "fixture-corrupt-lease",
                alarm: 62_002,
                drains: [{ runAt: 62_002, retryAt: 62_002, attempts: 5 }],
                rows: [1],
                seen: [3],
              },
            ],
            attempts: [{ at: 2, held: 0, outcome: "failed" }],
            state: "Finishing",
          },
          refused: {
            replies: ["finishing"],
            versions: [3],
            queue: [
              {
                at: 3_000,
                lease: 30_002,
                alarm: 6_002,
                drains: [{ runAt: 6_002, retryAt: 6_002, attempts: 2 }],
                rows: [1],
                seen: [3],
              },
              {
                at: 7_000,
                lease: 30_002,
                alarm: 30_002,
                drains: [{ runAt: 30_002, retryAt: 14_002, attempts: 3 }],
                rows: [1],
                seen: [3],
              },
            ],
            attempts: [
              { at: 2, held: 0, outcome: "failed" },
              { at: 30_002, held: 0, outcome: "ok" },
            ],
            state: "Completed",
          },
        });
      }),
  );

  it.effect(
    "cleanup Cause: a retried drain whose row and lease release both fail logs both failures, keeps its row, lease, retry and wake, and completes after the lease expires",
    () =>
      Effect.gen(function* () {
        const atStart = yield* Ref.make<ReadonlyArray<ReturnType<typeof timedFrom>["drains"]>>([]);

        const logged: globalThis.Array<{
          readonly at: number;
          readonly level: string;
          readonly message: unknown;
          readonly failures: ReadonlyArray<string>;
        }> = [];

        const capture = Logger.make(({ message, logLevel, cause, date }) => {
          if (LogLevel.isGreaterThanOrEqualTo(logLevel, "Warn")) {
            logged.push({
              at: date.getTime(),
              level: logLevel,
              message,
              failures: Array.map(cause.reasons, (reason) =>
                Cause.isDieReason(reason) && Predicate.isError(reason.defect)
                  ? `${reason.defect.name}: ${reason.defect.message}`
                  : globalThis.String(reason),
              ),
            });
          }
        });

        const recordingItsDrain = Effect.fnUntraced(function* (queues: HostQueuesService) {
          const now = yield* Clock.currentTimeMillis;
          const observed = yield* queues.queueOf({ object: accountWritePolicy, queue: "inbox" });
          yield* Ref.update(atStart, Array.append(timedFrom(now, observed).drains));
        });

        const run = yield* submitsObserved({
          script: [
            { ...quickFailure, during: recordingItsDrain },
            {
              ...quickFailure,
              during: (queues) =>
                Effect.andThen(
                  recordingItsDrain(queues),
                  queues.failOnce({ object: accountWritePolicy, queue: "inbox", step: "releaseLease" }),
                ),
            },
          ],
          resubmit: false,
          observeAt: [11_000],
        }).pipe(
          Effect.provideService(Logger.CurrentLoggers, new Set([capture])),
          Effect.provideService(References.MinimumLogLevel, "All"),
        );

        const drains = yield* Ref.get(atStart);
        const submittedAt = DateTime.toEpochMillis(october27);

        // The first drain fails at 2 ms and releases its lease. Its retry at 2 s is the row's second claim, with its
        // recovery wake 4 s ahead; its drain fails the row and then its lease release, so the alarm scheduler logs the
        // one Cause and keeps that retry (dispatchAlarmCallbacks in alchemy src/Workers/Workerd/AlarmCallback.ts). The
        // lease that drain took stays to 62 s; the retry at 6 s finds it busy and reschedules at its expiry.
        expect({
          ...run,
          drainsAtEachStart: drains,
          logged: Array.map(logged, ({ at, ...line }) => ({ ...line, at: at - submittedAt })),
        }).toStrictEqual({
          replies: ["finishing"],
          versions: [3],
          queue: [
            {
              at: 11_000,
              lease: 62_002,
              alarm: 62_002,
              drains: [{ runAt: 62_002, retryAt: 14_002, attempts: 3 }],
              rows: [1],
              seen: [3],
            },
          ],
          attempts: [
            { at: 2, held: 0, outcome: "failed" },
            { at: 2_002, held: 0, outcome: "failed" },
            { at: 62_002, held: 0, outcome: "ok" },
          ],
          state: "Completed",
          drainsAtEachStart: [
            [{ runAt: 2_000, retryAt: 2_000, attempts: 1 }],
            [{ runAt: 4_000, retryAt: 4_000, attempts: 2 }],
          ],
          logged: [
            {
              at: 2,
              level: "Error",
              message: ["Durable Object alarm callback failed"],
              failures: ["AccountUpdateFailed: "],
            },
            {
              at: 2_002,
              level: "Error",
              message: ["Durable Object alarm callback failed"],
              failures: ["AccountUpdateFailed: ", "Error: The test planted a failure of storage delete"],
            },
          ],
        });
      }),
  );

  it.effect("redelivers a reminder whose first delivery fails, and mails it once, under the same delivery key", () =>
    Effect.gen(function* () {
      const attempts = yield* Ref.make<ReadonlyArray<Attempt>>([]);
      const deliveries = yield* Ref.make<ReadonlyArray<Delivery>>([]);

      const scriptedMail = ReminderMail.toLayer(
        Effect.gen(function* () {
          const queues = yield* HostQueues;

          return {
            send: Effect.fnUntraced(function* ({ deliveryKey }) {
              const at = yield* Clock.currentTimeMillis;
              const sent = yield* Ref.get(deliveries);
              const { drains } = yield* queues.queueOf({ object: reminderDeliveryPolicy, queue: "inbox" });
              const outcome: Delivery["outcome"] = sent.length === 0 ? "failed" : "ok";
              yield* Ref.update(deliveries, Array.append({ at, deliveryKey, outcome, drains }));

              return yield* outcome === "failed" ? Effect.fail(ReminderMailUnavailable.make({})) : Effect.void;
            }),
          };
        }),
      );

      const observed = yield* inOwnWorld(
        Effect.gen(function* () {
          const clock = yield* HostClock;
          const api = yield* ClientOnboardingApi.clientInProcess;
          const onboardings = yield* ClientOnboarding;
          yield* clock.advanceTo({ at: october27 });
          const startedAt = yield* Clock.currentTimeMillis;
          yield* api.StartOnboarding({ userId: sam }, asSam);
          yield* clock.advanceTo({ at: DateTime.makeUnsafe(startedAt + 60_000) });
          const sent = yield* Ref.get(deliveries);
          const state = yield* onboardings.get(sam);

          return {
            state: state._tag,
            deliveries: Array.map(sent, ({ at, drains, ...delivery }) => ({
              ...delivery,
              at: at - startedAt,
              drains: Array.map(drains, ({ runAt, retryAt, attempts: claims }) => ({
                runAt: runAt - startedAt,
                retryAt: retryAt === null ? null : retryAt - startedAt,
                attempts: claims,
              })),
            })),
          };
        }),
        {
          script: [],
          attempts,
          host: {},
          replacing: Layer.merge(
            scriptedMail,
            Layer.succeed(ReminderOffsets, {
              reminders: { "12h": Duration.seconds(2), "1w": Duration.hours(1), "1m": Duration.hours(2) },
              churnGrace: Duration.hours(1),
              expireAfterChurn: Option.none(),
            }),
          ),
        },
      );

      // The 12-hour reminder falls due 2 s after the start, and its ReminderDue reaches the ReminderDelivery policy's
      // drain two alarms later, at 2,002 ms, as that callback's first claim, with its recovery wake 2 s ahead. The send
      // fails, so the callback retries 2 s after it and sends again, under the same key, as its second claim, whose
      // wake is 4 s ahead (defaultRetryPolicy in alchemy src/Workers/Workerd/AlarmCallback.ts).
      expect(observed).toStrictEqual({
        state: "NeedsProfile",
        deliveries: [
          {
            at: 2_002,
            deliveryKey: "ClientOnboarding/u-sam:2",
            outcome: "failed",
            drains: [{ runAt: 4_002, retryAt: 4_002, attempts: 1 }],
          },
          {
            at: 4_002,
            deliveryKey: "ClientOnboarding/u-sam:2",
            outcome: "ok",
            drains: [{ runAt: 8_002, retryAt: 8_002, attempts: 2 }],
          },
        ],
      });
    }),
  );

  it.effect(
    "a reminder's commit in its alarm pass, while another drain holds the outbox lease: its drain starts with no attempts, finds the lease busy and mails the reminder once at the lease's expiry",
    () =>
      Effect.gen(function* () {
        const attempts = yield* Ref.make<ReadonlyArray<Attempt>>([]);
        const mailed = yield* Ref.make<ReadonlyArray<{ readonly at: number; readonly deliveryKey: string }>>([]);

        const recordingMail = ReminderMail.toLayer(
          Effect.succeed({
            send: Effect.fnUntraced(function* ({ deliveryKey }) {
              const at = yield* Clock.currentTimeMillis;
              yield* Ref.update(mailed, Array.append({ at, deliveryKey }));
            }),
          }),
        );

        const observed = yield* inOwnWorld(
          Effect.gen(function* () {
            const clock = yield* HostClock;
            const queues = yield* HostQueues;
            const api = yield* ClientOnboardingApi.clientInProcess;
            const startedAt = yield* Clock.currentTimeMillis;

            const outbox = Effect.map(queues.queueOf({ object: samsAggregate, queue: "outbox" }), (queue) =>
              timedFrom(startedAt, queue),
            );

            yield* api.StartOnboarding({ userId: sam }, asSam);
            yield* clock.settle;
            // Stored as the RemindClient job's commit schedules its outbox drain, inside the alarm pass that runs the
            // job, so the drain finds it.
            yield* queues.writeLeaseOnce({
              object: samsAggregate,
              queue: "outbox",
              step: "rescheduleDrain",
              when: "after",
              lease: startedAt + 17_000,
            });

            yield* clock.advanceTo({ at: DateTime.makeUnsafe(startedAt + 2_000) });
            const afterThePass = yield* outbox;
            yield* clock.advanceTo({ at: DateTime.makeUnsafe(startedAt + 3_000) });
            const afterTheDrain = yield* outbox;
            yield* clock.advanceTo({ at: DateTime.makeUnsafe(startedAt + 60_000) });
            const delivered = yield* outbox;
            const sent = yield* Ref.get(mailed);

            return {
              afterThePass: { ...afterThePass, rows: afterThePass.rows.length },
              afterTheDrain: { ...afterTheDrain, rows: afterTheDrain.rows.length },
              delivered: delivered.rows,
              mailed: Array.map(sent, ({ at, deliveryKey }) => ({ at: at - startedAt, deliveryKey })),
            };
          }),
          {
            script: [],
            attempts,
            host: {},
            replacing: Layer.merge(
              recordingMail,
              Layer.succeed(ReminderOffsets, {
                reminders: { "12h": Duration.seconds(2), "1w": Duration.hours(1), "1m": Duration.hours(2) },
                churnGrace: Duration.hours(1),
                expireAfterChurn: Option.none(),
              }),
            ),
          },
        );

        // The drain's rows are progress, so the RemindClient pass that schedules it hands it no attempts (schedule in
        // alchemy src/Workers/Workerd/AlarmCallback.ts), and its alarm is 1 ms later. Busy, it asks for the lease's
        // expiry at 17 s inside its own pass, which has claimed it once, so the scheduler keeps the later of that and
        // the 2 s retry of that claim.
        expect(observed).toStrictEqual({
          afterThePass: {
            lease: 17_000,
            alarm: 2_001,
            drains: [{ runAt: 2_000, retryAt: null, attempts: 0 }],
            rows: 2,
            seen: [],
          },
          afterTheDrain: {
            lease: 17_000,
            alarm: 17_000,
            drains: [{ runAt: 17_000, retryAt: 4_001, attempts: 1 }],
            rows: 2,
            seen: [],
          },
          delivered: [],
          mailed: [{ at: 17_001, deliveryKey: "ClientOnboarding/u-sam:2" }],
        });
      }),
  );
});

/** One process's composition on a host built once: the onboarding model with `script` as its account write. */
const processOn = (
  host: Context.Context<Layer.Success<typeof layerHost>>,
  script: ReadonlyArray<Write>,
  attempts: Ref.Ref<ReadonlyArray<Attempt>>,
) =>
  Layer.build(
    composeOnboarding("retry", accountCaseTimings).pipe(
      Layer.provide(Layer.mergeAll(adapters, scriptedAccountStatus(script, attempts))),
      Layer.provide(layerPlatform),
      Layer.provideMerge(Layer.succeedContext(host)),
    ),
  );

const samsState = Effect.gen(function* () {
  const onboardings = yield* ClientOnboarding;

  return yield* onboardings.get(sam);
});

/** The attempts recorded, each counted from `from`. */
const attemptsFrom = (from: number, attempts: Ref.Ref<ReadonlyArray<Attempt>>) =>
  Effect.map(Ref.get(attempts), (recorded) =>
    Array.map(recorded, (attempt) => ({ ...attempt, at: attempt.at - from })),
  );

describe("InProcessCloudflare restart", () => {
  it.effect(
    "keeps each object's storage and alarm across a restart, and the next alarm runs on the composition built since",
    () =>
      Effect.gen(function* () {
        const host = yield* Layer.build(layerHost);
        const clock = Context.get(host, HostClock);
        const first = yield* Ref.make<ReadonlyArray<Attempt>>([]);
        const second = yield* Ref.make<ReadonlyArray<Attempt>>([]);
        const before = yield* processOn(host, [quickFailure, quickFailure, quickFailure], first);

        const submittedAt = yield* Effect.gen(function* () {
          const api = yield* ClientOnboardingApi.clientInProcess;
          yield* api.SaveProfile({ userId: sam, profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
          yield* api.AcceptTerms({ userId: sam }, asSam);
          const at = yield* Clock.currentTimeMillis;
          yield* api.Submit({ userId: sam }, asSam);
          yield* clock.advanceBy({ duration: "5 seconds" });

          return at;
        }).pipe(Effect.provideContext(before));

        const after = yield* processOn(host, [], second);
        yield* Context.get(host, HostProcess).restart;
        yield* clock.advanceBy({ duration: "55 seconds" });
        const state = yield* samsState.pipe(Effect.provideContext(after));
        const attemptsBefore = yield* attemptsFrom(submittedAt, first);
        const attemptsAfter = yield* attemptsFrom(submittedAt, second);

        // The second failure's retry, due 4 s after it, is the policy's stored alarm across the restart.
        expect({ before: attemptsBefore, after: attemptsAfter, state: state._tag }).toStrictEqual({
          before: [
            { at: 2, held: 0, outcome: "failed" },
            { at: 2_002, held: 0, outcome: "failed" },
          ],
          after: [{ at: 6_002, held: 0, outcome: "ok" }],
          state: "Completed",
        });
      }).pipe(Effect.scoped),
  );

  it.effect("refuses to restart while a delivery is still running, naming the sleeps and the work it leaves", () =>
    Effect.gen(function* () {
      const host = yield* Layer.build(layerHost);
      const clock = Context.get(host, HostClock);
      const attempts = yield* Ref.make<ReadonlyArray<Attempt>>([]);
      const running = yield* processOn(host, [slowFailure], attempts);

      yield* Effect.gen(function* () {
        const api = yield* ClientOnboardingApi.clientInProcess;
        yield* api.SaveProfile({ userId: sam, profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
        yield* api.AcceptTerms({ userId: sam }, asSam);
        yield* api.Submit({ userId: sam }, asSam);
        yield* clock.advanceBy({ duration: "1 second" });
      }).pipe(Effect.provideContext(running));

      const refused = yield* endedWith(Context.get(host, HostProcess).restart);
      yield* clock.advanceBy({ duration: "3 minutes" });
      const state = yield* samsState.pipe(Effect.provideContext(running));

      expect({ refused, state: state._tag }).toStrictEqual({
        // The held write's 12-second sleep and AccountWrite's DeliveryDeadline around it, in the policy's alarm pass.
        refused:
          "HostProcess cannot restart while work is in flight: 2 pending sleeps, the alarm handler of Onboarding.Domain/Onboarding.AccountWritePolicy/ClientOnboarding/u-sam",
        state: "Completed",
      });
    }).pipe(Effect.scoped),
  );

  it.effect("refuses to restart while a blockConcurrencyWhile section is held, naming the object, then restarts", () =>
    Effect.gen(function* () {
      const objects = new Map<string, HostedObject>();
      const attempts = yield* Ref.make<ReadonlyArray<Attempt>>([]);

      const restarts = yield* inOwnWorld(
        Effect.gen(function* () {
          const api = yield* ClientOnboardingApi.clientInProcess;
          const clock = yield* HostClock;
          const hostProcess = yield* HostProcess;
          yield* api.SaveProfile({ userId: sam, profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
          yield* clock.settle;
          const gate = heldSection();
          void objects.get(samsAggregate)?.blockConcurrencyWhile(() => gate.held);
          const whileHeld = yield* endedWith(hostProcess.restart);
          gate.release();
          const onceReleased = yield* endedWith(hostProcess.restart);

          return { whileHeld, onceReleased };
        }),
        { script: [], attempts, host: { onObject: (object) => void objects.set(object.id, object) } },
      );

      expect(restarts).toStrictEqual({
        whileHeld:
          "HostProcess cannot restart while work is in flight: the held gate of Onboarding.Domain/Onboarding.ClientOnboardingAggregate/u-sam",
        onceReleased: "at rest",
      });
    }),
  );

  it.effect("still fails a case whose fault, planted before a restart, never fires after it", () =>
    Effect.gen(function* () {
      const attempts = yield* Ref.make<ReadonlyArray<Attempt>>([]);

      const ended = yield* endedWith(
        inOwnWorld(
          Effect.gen(function* () {
            const api = yield* ClientOnboardingApi.clientInProcess;
            const clock = yield* HostClock;
            const hostProcess = yield* HostProcess;
            const queues = yield* HostQueues;
            yield* api.SaveProfile({ userId: sam, profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
            yield* clock.settle;
            yield* queues.failOnce({ object: accountWritePolicy, queue: "inbox", step: "releaseLease" });
            yield* hostProcess.restart;
          }),
          { script: [], attempts, host: {} },
        ),
      );

      expect(ended).toBe(
        "Planted faults that never fired: Onboarding.Domain/Onboarding.AccountWritePolicy/ClientOnboarding/u-sam inbox releaseLease",
      );
    }),
  );
});

describe("InProcessCloudflare's reports", () => {
  it.effect("fails a settle that meets two defects, naming both", () =>
    Effect.gen(function* () {
      const ended = yield* endedAfterSave(
        (aggregate) => {
          aggregate.waitUntil(Promise.reject(new Error("the first work broke")));
          aggregate.waitUntil(Promise.reject(new Error("the second work broke")));
        },
        { settleAfter: true },
      );

      expect(ended).toMatch(
        /^Work handed to waitUntil by Onboarding\.Domain\/Onboarding\.ClientOnboardingAggregate\/u-sam failed:\nError: the first work broke\n[^]*\n\nWork handed to waitUntil by Onboarding\.Domain\/Onboarding\.ClientOnboardingAggregate\/u-sam failed:\nError: the second work broke\n/u,
      );
    }),
  );

  it.effect("names the waitUntil work that never settles beside a defect at teardown", () =>
    Effect.gen(function* () {
      const ended = yield* endedAfterSave((aggregate) => {
        aggregate.waitUntil(Promise.race<void>([]));
        aggregate.waitUntil(Promise.reject(new Error("the late work broke")));
      });

      expect(ended).toMatch(
        /^The test ended with work in flight: 0 pending sleeps, 0 pending tasks, 1 unreported defects, 0 held gates, 1 waitUntil promises unsettled after 10000 macrotasks \(Onboarding\.Domain\/Onboarding\.ClientOnboardingAggregate\/u-sam\)\n\nWork handed to waitUntil by Onboarding\.Domain\/Onboarding\.ClientOnboardingAggregate\/u-sam failed:\nError: the late work broke\n/u,
      );
    }),
  );

  it.effect("names the waitUntil work a held gate leaves at teardown", () =>
    Effect.gen(function* () {
      const ended = yield* endedAfterSave((aggregate) => {
        aggregate.waitUntil(Promise.race<void>([]));
        void aggregate.blockConcurrencyWhile(() =>
          Promise.resolve().then(() => aggregate.blockConcurrencyWhile(() => Promise.resolve())),
        );
      });

      expect(ended).toBe(
        "The test ended with work in flight: 0 pending sleeps, 0 pending tasks, 0 unreported defects, 1 held gates (Onboarding.Domain/Onboarding.ClientOnboardingAggregate/u-sam), 1 waitUntil promises unsettled after 10000 macrotasks (Onboarding.Domain/Onboarding.ClientOnboardingAggregate/u-sam)",
      );
    }),
  );

  it.effect("names a planted fault that never fired beside the work a case left in flight", () =>
    Effect.gen(function* () {
      const misnamed: Write = {
        ...slowFailure,
        during: (queues) =>
          queues.failOnce({
            object: "Onboarding.Domain/Onboarding.AccountWritePolicy/ClientOnboarding/u-nobody",
            queue: "inbox",
            step: "releaseLease",
          }),
      };

      const ended = yield* endedWith(submitOnce([misnamed], { from: october27, for: 5_000 }));

      expect(ended).toMatch(
        /^The test ended with work in flight: [1-9]\d* pending sleeps, [^]*\n\nPlanted faults that never fired: Onboarding\.Domain\/Onboarding\.AccountWritePolicy\/ClientOnboarding\/u-nobody inbox releaseLease$/u,
      );
    }),
  );

  it.effect("counts a planted fault as fired when work the case left in waitUntil fires it at teardown", () =>
    Effect.gen(function* () {
      const attempts = yield* Ref.make<ReadonlyArray<Attempt>>([]);

      // Domain drains its queues only from alarms, so the work is the account write's own: a later listing of rows,
      // handed to the policy's waitUntil, which the plant fails.
      const leavingWork: Write = {
        holdFor: 0,
        outcome: "ok",
        during: (queues) =>
          Effect.andThen(
            queues.failOnce({ object: accountWritePolicy, queue: "outbox", step: "listRows" }),
            Effect.serviceOption(DurableObjectState).pipe(
              Effect.flatMap(
                Option.match({
                  onNone: () => Effect.die(new Error("The account write ran without its policy's state")),
                  onSome: (state) =>
                    Effect.sync(() =>
                      state.raw.waitUntil(
                        nextMacrotask().then(() => state.raw.storage.list({ prefix: "outbox:", limit: 128 })),
                      ),
                    ),
                }),
              ),
            ),
          ),
      };

      const ended = yield* endedWith(
        inOwnWorld(
          Effect.gen(function* () {
            const api = yield* ClientOnboardingApi.clientInProcess;
            const clock = yield* HostClock;
            yield* api.SaveProfile({ userId: sam, profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
            yield* api.AcceptTerms({ userId: sam }, asSam);
            yield* api.Submit({ userId: sam }, asSam);
            yield* clock.advanceBy({ duration: "2 millis" });
          }),
          { script: [leavingWork], attempts, host: {} },
        ),
      );

      expect(ended).toBe("at rest");
    }),
  );

  it.effect("fails a read of a queue whose stored key names no seq, naming the key", () =>
    Effect.gen(function* () {
      const attempts = yield* Ref.make<ReadonlyArray<Attempt>>([]);

      const strayMarker: Write = {
        holdFor: 0,
        outcome: "ok",
        during: () =>
          Effect.serviceOption(DurableObjectState).pipe(
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.die(new Error("The account write ran without its policy's state")),
                onSome: (state) =>
                  Effect.promise(() => state.raw.storage.put("seen:ClientOnboarding/u-sam:not-a-seq", true)),
              }),
            ),
          ),
      };

      const ended = yield* endedWith(
        inOwnWorld(
          Effect.gen(function* () {
            const clock = yield* HostClock;
            const queues = yield* HostQueues;
            const api = yield* ClientOnboardingApi.clientInProcess;
            yield* api.SaveProfile({ userId: sam, profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
            yield* api.AcceptTerms({ userId: sam }, asSam);
            yield* api.Submit({ userId: sam }, asSam);
            yield* clock.advanceBy({ duration: "1 second" });
            yield* queues.queueOf({ object: accountWritePolicy, queue: "inbox" });
          }),
          { script: [strayMarker], attempts, host: {} },
        ),
      );

      expect(ended).toBe("The stored key seen:ClientOnboarding/u-sam:not-a-seq names no seq");
    }),
  );

  it.effect("fails a case whose waitUntil work never settles beside work that keeps settling, naming the object", () =>
    Effect.gen(function* () {
      // Twice the host's settle bound: the work keeps settling past it, and ends by itself even if teardown hangs,
      // where a finalizer cannot be interrupted and so cannot stop it.
      const renewing = { left: 20_000 };

      const renew = (aggregate: HostedObject) => {
        if (renewing.left > 0) {
          renewing.left -= 1;
          aggregate.waitUntil(nextMacrotask().then(() => renew(aggregate)));
        }
      };

      const ended = yield* endedAfterSave((aggregate) => {
        aggregate.waitUntil(Promise.race<void>([]));
        renew(aggregate);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            renewing.left = 0;
          }),
        ),
      );

      expect(ended).toBe(
        "Work handed to waitUntil did not settle in 10000 macrotasks: Onboarding.Domain/Onboarding.ClientOnboardingAggregate/u-sam",
      );
    }),
  );
});

describe("InProcessCloudflare on its own", () => {
  it.layer(inProcessCloudflare)((withHost) => {
    withHost.effect("refuses TestClock.adjust, which would move time without stepping through the host's sleeps", () =>
      Effect.gen(function* () {
        const adjusted = yield* TestClock.adjust("1 minute").pipe(
          Effect.as("adjusted"),
          Effect.catchDefect(() => Effect.succeed("died")),
        );

        expect(adjusted).toBe("died");
      }),
    );
  });
});
