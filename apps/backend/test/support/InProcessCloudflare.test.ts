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
const accountWritePolicy = "Onboarding.AccountWritePolicy/ClientOnboarding/u-sam";

/** Sam's aggregate, which holds the workflow's scheduled commands. */
const samsAggregate = "Onboarding.ClientOnboardingAggregate/u-sam";

/** The ReminderDelivery policy's object for Sam's workflow. */
const reminderDeliveryPolicy = "Onboarding.ReminderDeliveryPolicy/ClientOnboarding/u-sam";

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

      yield* api.SaveProfile(sam, { profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
      yield* api.AcceptTerms(sam, {}, asSam);
      const submittedAt = yield* Clock.currentTimeMillis;
      const submitted = yield* api.Submit(sam, {}, asSam);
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
        yield* api.SaveProfile(sam, { profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
        yield* clock.settle;
        const aggregate = objects.get("Onboarding.ClientOnboardingAggregate/u-sam");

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
  it.effect("fast: the kick, the 10 s backstop and the scheduler's 30 s retry complete one Submit", () =>
    Effect.gen(function* () {
      const result = yield* submitOnce([quickFailure, quickFailure], { from: october27, for: 180_000 });

      expect(result).toStrictEqual({
        reply: "finishing",
        attempts: [
          { at: 0, held: 0, outcome: "failed" },
          { at: 10_000, held: 0, outcome: "failed" },
          { at: 40_000, held: 0, outcome: "ok" },
        ],
        state: "Completed",
      });
    }),
  );

  it.effect(
    "slow: the kick's write outlives the 10 s backstop, which finds the lease busy and runs again when the 60 s lease expires, without a resubmit",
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

        // At the first attempt's start, the policy's drain row is the backstop its receive staged, due 10 s later and
        // never claimed, so the attempt ran on the kick (alchemy src/Workers/Workerd/AlarmCallback.ts:444-470).
        expect({ ...result, drainsAtFirstStart: drains }).toStrictEqual({
          reply: "finishing",
          attempts: [
            { at: 0, held: 12_000, outcome: "failed" },
            { at: 60_000, held: 0, outcome: "ok" },
          ],
          state: "Completed",
          drainsAtFirstStart: [[{ runAt: 10_000, retryAt: null, attempts: 0 }]],
        });
      }),
  );

  it.effect(
    "overlap: the busy backstop moves its drain to the lease's expiry, and after two slow failures the recheck's kick writes the account",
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
            yield* api.SaveProfile(sam, { profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
            yield* api.AcceptTerms(sam, {}, asSam);
            const submittedAt = yield* Clock.currentTimeMillis;
            const submitted = yield* api.Submit(sam, {}, asSam);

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
                  version: drain.version,
                  runAt: drain.runAt - submittedAt,
                  retryAt: drain.retryAt === null ? null : drain.retryAt - submittedAt,
                  attempts: drain.attempts,
                })),
              };
            });

            const atSubmit = yield* queueAt(0);
            const whileHeld = yield* queueAt(11_000);
            const afterFailure = yield* queueAt(42_000);
            const atSecond = yield* queueAt(60_000);
            yield* clock.advanceTo({ at: DateTime.makeUnsafe(submittedAt + 240_000) });
            const recorded = yield* Ref.get(attempts);
            const state = yield* onboardings.get(sam);

            return {
              reply: submitted.reply.state,
              queue: [atSubmit, whileHeld, afterFailure, atSecond],
              attempts: Array.map(recorded, (attempt) => ({ ...attempt, at: attempt.at - submittedAt })),
              state: state._tag,
            };
          }),
          { script: [slowFailure, slowFailure], attempts, host: {} },
        );

        const versions = Array.dedupe(
          Array.flatMap(observed.queue, ({ drains }) => Array.map(drains, (d) => d.version)),
        );

        const named = Array.map(observed.queue, ({ drains, ...rest }) => ({
          ...rest,
          drains: Array.map(drains, ({ version, ...drain }) => ({
            ...drain,
            version: Option.getOrElse(
              Array.findFirstIndex(versions, (seen) => seen === version),
              () => -1,
            ),
          })),
        }));

        // A drain's lease is 60 s (LEASE_MS in @alchemy.run/domain src/DurableObjects.ts), its backstop 10 s, and the
        // alarm scheduler retries a claimed callback 30 s, then 60 s, after its claim (alchemy
        // src/Workers/Workerd/AlarmCallback.ts:39-46). Versions are numbered by first appearance.
        expect({ ...observed, queue: named }).toStrictEqual({
          reply: "finishing",
          queue: [
            {
              at: 0,
              lease: 60_000,
              alarm: 10_000,
              drains: [{ version: 0, runAt: 10_000, retryAt: null, attempts: 0 }],
            },
            {
              at: 11_000,
              lease: 60_000,
              alarm: 60_000,
              drains: [{ version: 1, runAt: 60_000, retryAt: 40_000, attempts: 1 }],
            },
            {
              at: 42_000,
              lease: null,
              alarm: 60_000,
              drains: [{ version: 1, runAt: 60_000, retryAt: 40_000, attempts: 1 }],
            },
            {
              at: 60_000,
              lease: 120_000,
              alarm: 120_000,
              drains: [{ version: 1, runAt: 120_000, retryAt: 120_000, attempts: 2 }],
            },
          ],
          attempts: [
            { at: 0, held: 12_000, outcome: "failed" },
            { at: 60_000, held: 12_000, outcome: "failed" },
            { at: 120_000, held: 0, outcome: "ok" },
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
            yield* api.SaveProfile(sam, { profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
            yield* api.AcceptTerms(sam, {}, asSam);
            const submittedAt = yield* Clock.currentTimeMillis;
            const submitted = yield* api.Submit(sam, {}, asSam);
            const repeated = yield* api.Submit(sam, {}, asSam);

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
          attempts: [{ at: 0, held: 0, outcome: "unwritable" }],
        });
      }),
  );

  it.effect("starts its clock where Alchemy's alarm scheduler accepts it, so a Submit needs no advance first", () =>
    Effect.gen(function* () {
      const result = yield* submitOnce([quickFailure, quickFailure], { for: 180_000 });

      expect(result).toStrictEqual({
        reply: "finishing",
        attempts: [
          { at: 0, held: 0, outcome: "failed" },
          { at: 10_000, held: 0, outcome: "failed" },
          { at: 40_000, held: 0, outcome: "ok" },
        ],
        state: "Completed",
      });
    }),
  );

  it.effect("fails a case that ends while its account write is still held, naming the work left", () =>
    Effect.gen(function* () {
      const ended = yield* endedWith(submitOnce([slowFailure], { from: october27, for: 5_000 }));

      expect(ended).toMatch(
        /^The test ended with work in flight: [1-9]\d* pending sleeps, 0 pending tasks, 0 unreported defects, 0 held gates, 2 waitUntil promises unsettled after 10000 macrotasks \(Onboarding\.AccountWritePolicy\/ClientOnboarding\/u-sam\)$/u,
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

        expect(result).toStrictEqual({
          reply: "finishing",
          attempts: [
            { at: 0, held: 0, outcome: "failed" },
            { at: 60_000, held: 0, outcome: "ok" },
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
            object: "Onboarding.AccountWritePolicy/ClientOnboarding/u-nobody",
            queue: "inbox",
            step: "releaseLease",
          }),
      };

      const ended = yield* endedWith(submitOnce([misnamed], { from: october27, for: 180_000 }));

      expect(ended).toBe(
        "Planted faults that never fired: Onboarding.AccountWritePolicy/ClientOnboarding/u-nobody inbox releaseLease",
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
        "The test ended with work in flight: 0 pending sleeps, 0 pending tasks, 0 unreported defects, 1 held gates (Onboarding.ClientOnboardingAggregate/u-sam)",
      );
    }),
  );

  it.effect("fails a case whose waitUntil work rejects after the last settle, naming the rejection", () =>
    Effect.gen(function* () {
      const ended = yield* endedAfterSave((aggregate) =>
        aggregate.waitUntil(Promise.reject(new Error("the late work broke"))),
      );

      expect(ended).toMatch(
        /^The test ended with work in flight: 0 pending sleeps, 0 pending tasks, 1 unreported defects, 0 held gates\n\nWork handed to waitUntil by Onboarding\.ClientOnboardingAggregate\/u-sam failed:\nError: the late work broke\n {4}at /u,
      );
    }),
  );

  it.effect("fails a case whose waitUntil work never settles, naming the object, without waiting on real time", () =>
    Effect.gen(function* () {
      const ended = yield* endedAfterSave((aggregate) => aggregate.waitUntil(Promise.race<void>([])));

      expect(ended).toBe(
        "Work handed to waitUntil did not settle in 10000 macrotasks: Onboarding.ClientOnboardingAggregate/u-sam",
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
      yield* api.SaveProfile(sam, { profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
      yield* api.AcceptTerms(sam, {}, asSam);
      const submittedAt = yield* Clock.currentTimeMillis;
      const submit = yield* api.Submit(sam, {}, asSam);
      const repeats = yield* resubmit ? Effect.map(api.Submit(sam, {}, asSam), Array.of) : Effect.succeed([]);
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
    "takeover: a holder that outlives its lease cannot acknowledge or release its successor's work, on success or failure",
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
                yield* api.SaveProfile(sam, { profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
                yield* api.AcceptTerms(sam, {}, asSam);
                const submittedAt = yield* Clock.currentTimeMillis;
                const submitted = yield* api.Submit(sam, {}, asSam);
                const atStaleStart = yield* accountWriteQueueAt(submittedAt, 0);
                const atSuccessorStart = yield* accountWriteQueueAt(submittedAt, 60_000);
                const afterStale = yield* accountWriteQueueAt(submittedAt, 76_000);
                const afterSuccessor = yield* accountWriteQueueAt(submittedAt, 86_000);
                yield* clock.advanceTo({ at: DateTime.makeUnsafe(submittedAt + 240_000) });
                const recorded = yield* Ref.get(attempts);
                const state = yield* onboardings.get(sam);

                return {
                  staleOutcome,
                  reply: submitted.reply.state,
                  queue: [atStaleStart, atSuccessorStart, afterStale, afterSuccessor],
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

        // The stale drain took the 60 s lease at Submit (LEASE_MS in @alchemy.run/domain src/DurableObjects.ts); the
        // backstop found it busy and ran again at its expiry, as the successor, under a lease to 120 s.
        expect(runs).toStrictEqual(
          Array.map(["ok", "failed"] as const, (staleOutcome) => ({
            staleOutcome,
            reply: "finishing",
            queue: [
              { at: 0, lease: 60_000, rows: [1] },
              { at: 60_000, lease: 120_000, rows: [1] },
              { at: 76_000, lease: 120_000, rows: [1] },
              { at: 86_000, lease: null, rows: [] },
            ],
            attempts: [
              { at: 0, held: 75_000, outcome: staleOutcome },
              { at: 60_000, held: 25_000, outcome: "ok" },
            ],
            state: "Completed",
          })),
        );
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

        // The first drain's attempt fails at once; the backstop at 10 s finds the successor's lease, to 30 s, as it lists
        // its rows, starts none, and fails, so the callback retries 30 s later (alchemy
        // src/Workers/Workerd/AlarmCallback.ts:39-46). In the next, the backstop's attempt succeeds on the first Submit's
        // row and loses the lease, to 40 s, as it acknowledges it; the repeated Submit's row waits for the retry at 40 s.
        expect({ first: leaseAndRows(first), next: leaseAndRows(next) }).toStrictEqual({
          first: {
            replies: ["finishing"],
            versions: [3],
            queue: [{ at: 10_000, lease: 30_000, rows: [1], seen: [3] }],
            attempts: [
              { at: 0, held: 0, outcome: "failed" },
              { at: 40_000, held: 0, outcome: "ok" },
            ],
            state: "Completed",
          },
          next: {
            replies: ["finishing", "finishing"],
            versions: [3, 4],
            queue: [
              { at: 11_000, lease: 40_000, rows: [2], seen: [3, 4] },
              { at: 55_000, lease: null, rows: [], seen: [3, 4] },
            ],
            attempts: [
              { at: 0, held: 3_000, outcome: "failed" },
              { at: 10_000, held: 0, outcome: "ok" },
            ],
            state: "Completed",
          },
        });
      }),
  );

  it.effect(
    "stored leases and storage faults: a foreign lease waits out its expiry, a corrupt one stops the queue with its wake, a refused reschedule keeps its retry, and a failed release keeps the lease until it expires",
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
              script: [{ holdFor: 15_000, outcome: "failed" as const, during: failing("rescheduleDrain") }],
              observeAt: [11_000, 16_000],
            },
          ],
          ({ script, observeAt }) => submitsObserved({ script, resubmit: false, observeAt }),
          { concurrency: 1 },
        );

        const [numeric, structured, releaseFails, corrupt, refused] = runs;

        // Each attempt writes the lease or plants the fault as it starts, after its drain took the 60 s lease. A busy
        // callback reschedules at the lease's expiry, and the scheduler runs it at the later of that and its own 30 s
        // retry from the claim (alchemy src/Workers/Workerd/AlarmCallback.ts:296-345). A corrupt lease fails every
        // drain, whose callback keeps backing off, 30 s, then 60 s. A refused reschedule fails the callback at 10 s,
        // which keeps the claim's retry at 40 s; the kick's write ends at 15 s and releases its lease.
        expect({ numeric, structured, releaseFails, corrupt, refused }).toStrictEqual({
          numeric: {
            replies: ["finishing"],
            versions: [3],
            queue: [
              {
                at: 1_000,
                lease: 30_000,
                alarm: 10_000,
                drains: [{ runAt: 10_000, retryAt: null, attempts: 0 }],
                rows: [1],
                seen: [3],
              },
            ],
            attempts: [
              { at: 0, held: 0, outcome: "failed" },
              { at: 40_000, held: 0, outcome: "ok" },
            ],
            state: "Completed",
          },
          structured: {
            replies: ["finishing"],
            versions: [3],
            queue: [
              {
                at: 1_000,
                lease: { owner: "fixture-successor", expiresAt: 30_000 },
                alarm: 10_000,
                drains: [{ runAt: 10_000, retryAt: null, attempts: 0 }],
                rows: [1],
                seen: [3],
              },
            ],
            attempts: [
              { at: 0, held: 0, outcome: "failed" },
              { at: 40_000, held: 0, outcome: "ok" },
            ],
            state: "Completed",
          },
          releaseFails: {
            replies: ["finishing"],
            versions: [3],
            queue: [
              {
                at: 1_000,
                lease: 60_000,
                alarm: 10_000,
                drains: [{ runAt: 10_000, retryAt: null, attempts: 0 }],
                rows: [1],
                seen: [3],
              },
            ],
            attempts: [
              { at: 0, held: 0, outcome: "failed" },
              { at: 60_000, held: 0, outcome: "ok" },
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
                alarm: 100_000,
                drains: [{ runAt: 100_000, retryAt: 100_000, attempts: 2 }],
                rows: [1],
                seen: [3],
              },
            ],
            attempts: [{ at: 0, held: 0, outcome: "failed" }],
            state: "Finishing",
          },
          refused: {
            replies: ["finishing"],
            versions: [3],
            queue: [
              {
                at: 11_000,
                lease: 60_000,
                alarm: 40_000,
                drains: [{ runAt: 40_000, retryAt: 40_000, attempts: 1 }],
                rows: [1],
                seen: [3],
              },
              {
                at: 16_000,
                lease: null,
                alarm: 40_000,
                drains: [{ runAt: 40_000, retryAt: 40_000, attempts: 1 }],
                rows: [1],
                seen: [3],
              },
            ],
            attempts: [
              { at: 0, held: 15_000, outcome: "failed" },
              { at: 40_000, held: 0, outcome: "ok" },
            ],
            state: "Completed",
          },
        });
      }),
  );

  it.effect(
    "cleanup Cause: a backstop drain whose row and lease release both fail logs both failures, keeps its row, lease, retry and wake, and completes after the lease expires",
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

        // The kick fails at once; the backstop at 10 s is the row's first claim, and its drain fails the row and then
        // its lease release, so the alarm scheduler logs the one Cause and keeps the claim's 30 s retry (alchemy
        // src/Workers/Workerd/AlarmCallback.ts:519-538). The lease the backstop took stays to 70 s; the retry at 40 s
        // finds it busy and reschedules at the later of its expiry and the next 60 s retry.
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
              lease: 70_000,
              alarm: 40_000,
              drains: [{ runAt: 40_000, retryAt: 40_000, attempts: 1 }],
              rows: [1],
              seen: [3],
            },
          ],
          attempts: [
            { at: 0, held: 0, outcome: "failed" },
            { at: 10_000, held: 0, outcome: "failed" },
            { at: 100_000, held: 0, outcome: "ok" },
          ],
          state: "Completed",
          drainsAtEachStart: [
            [{ runAt: 10_000, retryAt: null, attempts: 0 }],
            [{ runAt: 30_000, retryAt: 30_000, attempts: 1 }],
          ],
          logged: [
            {
              at: 10_000,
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
          yield* api.StartOnboarding(sam, {}, asSam);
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

      // The 12-hour reminder falls due 2 s after the start, and its ReminderDue's kick delivers it at once. The inbox
      // drain's backstop, staged 10 s ahead as that delivery arrived, sends it again as its first claim, which moves the
      // row to its 30 s retry (alchemy src/Workers/Workerd/AlarmCallback.ts:39-46).
      expect(observed).toStrictEqual({
        state: "NeedsProfile",
        deliveries: [
          {
            at: 2_000,
            deliveryKey: "ClientOnboarding/u-sam:2",
            outcome: "failed",
            drains: [{ runAt: 12_000, retryAt: null, attempts: 0 }],
          },
          {
            at: 12_000,
            deliveryKey: "ClientOnboarding/u-sam:2",
            outcome: "ok",
            drains: [{ runAt: 42_000, retryAt: 42_000, attempts: 1 }],
          },
        ],
      });
    }),
  );

  it.effect(
    "a reminder's commit in its alarm pass, while another drain holds the outbox lease: the kick schedules nothing, and the backstop, due 10 s later with no attempts, finds the lease busy and mails the reminder once at its first retry, past the lease's expiry",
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

            yield* api.StartOnboarding(sam, {}, asSam);
            yield* clock.settle;
            // Stored as the RemindClient job's commit stages its backstop, inside the alarm pass that runs the job,
            // so the kick that follows the commit finds it.
            yield* queues.writeLeaseOnce({
              object: samsAggregate,
              queue: "outbox",
              step: "rescheduleDrain",
              when: "after",
              lease: startedAt + 17_000,
            });

            yield* clock.advanceTo({ at: DateTime.makeUnsafe(startedAt + 2_000) });
            const afterThePass = yield* outbox;
            yield* clock.advanceTo({ at: DateTime.makeUnsafe(startedAt + 12_000) });
            const afterTheBackstop = yield* outbox;
            yield* clock.advanceTo({ at: DateTime.makeUnsafe(startedAt + 60_000) });
            const delivered = yield* outbox;
            const sent = yield* Ref.get(mailed);

            return {
              afterThePass: { ...afterThePass, rows: afterThePass.rows.length },
              afterTheBackstop: { ...afterTheBackstop, rows: afterTheBackstop.rows.length },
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

        // The backstop's rows are progress, so the RemindClient pass that stages it hands it no attempts. Busy at 12 s, it
        // asks for the lease's expiry at 17 s inside its own pass, which has claimed it once, so the scheduler takes the
        // later of that and its 30 s retry (alchemy src/Workers/Workerd/AlarmCallback.ts:39-46).
        expect(observed).toStrictEqual({
          afterThePass: {
            lease: 17_000,
            alarm: 12_000,
            drains: [{ runAt: 12_000, retryAt: null, attempts: 0 }],
            rows: 2,
            seen: [],
          },
          afterTheBackstop: {
            lease: 17_000,
            alarm: 42_000,
            drains: [{ runAt: 42_000, retryAt: 42_000, attempts: 1 }],
            rows: 2,
            seen: [],
          },
          delivered: [],
          mailed: [{ at: 42_000, deliveryKey: "ClientOnboarding/u-sam:2" }],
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
          yield* api.SaveProfile(sam, { profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
          yield* api.AcceptTerms(sam, {}, asSam);
          const at = yield* Clock.currentTimeMillis;
          yield* api.Submit(sam, {}, asSam);
          yield* clock.advanceBy({ duration: "15 seconds" });

          return at;
        }).pipe(Effect.provideContext(before));

        const after = yield* processOn(host, [], second);
        yield* Context.get(host, HostProcess).restart;
        yield* clock.advanceBy({ duration: "45 seconds" });
        const state = yield* samsState.pipe(Effect.provideContext(after));
        const attemptsBefore = yield* attemptsFrom(submittedAt, first);
        const attemptsAfter = yield* attemptsFrom(submittedAt, second);

        expect({ before: attemptsBefore, after: attemptsAfter, state: state._tag }).toStrictEqual({
          before: [
            { at: 0, held: 0, outcome: "failed" },
            { at: 10_000, held: 0, outcome: "failed" },
          ],
          after: [{ at: 40_000, held: 0, outcome: "ok" }],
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
        yield* api.SaveProfile(sam, { profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
        yield* api.AcceptTerms(sam, {}, asSam);
        yield* api.Submit(sam, {}, asSam);
        yield* clock.advanceBy({ duration: "1 second" });
      }).pipe(Effect.provideContext(running));

      const refused = yield* endedWith(Context.get(host, HostProcess).restart);
      yield* clock.advanceBy({ duration: "3 minutes" });
      const state = yield* samsState.pipe(Effect.provideContext(running));

      expect({ refused, state: state._tag }).toStrictEqual({
        // The held write's 12-second sleep and AccountWrite's DeliveryDeadline around it, in the policy's kick.
        refused:
          "HostProcess cannot restart while work is in flight: 2 pending sleeps, waitUntil work of Onboarding.AccountWritePolicy/ClientOnboarding/u-sam",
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
          yield* api.SaveProfile(sam, { profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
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
          "HostProcess cannot restart while work is in flight: the held gate of Onboarding.ClientOnboardingAggregate/u-sam",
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
            yield* api.SaveProfile(sam, { profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
            yield* clock.settle;
            yield* queues.failOnce({ object: accountWritePolicy, queue: "inbox", step: "releaseLease" });
            yield* hostProcess.restart;
          }),
          { script: [], attempts, host: {} },
        ),
      );

      expect(ended).toBe(
        "Planted faults that never fired: Onboarding.AccountWritePolicy/ClientOnboarding/u-sam inbox releaseLease",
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
        /^Work handed to waitUntil by Onboarding\.ClientOnboardingAggregate\/u-sam failed:\nError: the first work broke\n[^]*\n\nWork handed to waitUntil by Onboarding\.ClientOnboardingAggregate\/u-sam failed:\nError: the second work broke\n/u,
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
        /^The test ended with work in flight: 0 pending sleeps, 0 pending tasks, 1 unreported defects, 0 held gates, 1 waitUntil promises unsettled after 10000 macrotasks \(Onboarding\.ClientOnboardingAggregate\/u-sam\)\n\nWork handed to waitUntil by Onboarding\.ClientOnboardingAggregate\/u-sam failed:\nError: the late work broke\n/u,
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
        "The test ended with work in flight: 0 pending sleeps, 0 pending tasks, 0 unreported defects, 1 held gates (Onboarding.ClientOnboardingAggregate/u-sam), 1 waitUntil promises unsettled after 10000 macrotasks (Onboarding.ClientOnboardingAggregate/u-sam)",
      );
    }),
  );

  it.effect("names a planted fault that never fired beside the work a case left in flight", () =>
    Effect.gen(function* () {
      const misnamed: Write = {
        ...slowFailure,
        during: (queues) =>
          queues.failOnce({
            object: "Onboarding.AccountWritePolicy/ClientOnboarding/u-nobody",
            queue: "inbox",
            step: "releaseLease",
          }),
      };

      const ended = yield* endedWith(submitOnce([misnamed], { from: october27, for: 5_000 }));

      expect(ended).toMatch(
        /^The test ended with work in flight: [1-9]\d* pending sleeps, [^]*\n\nPlanted faults that never fired: Onboarding\.AccountWritePolicy\/ClientOnboarding\/u-nobody inbox releaseLease$/u,
      );
    }),
  );

  it.effect("counts a planted fault as fired when work the case left in waitUntil fires it at teardown", () =>
    Effect.gen(function* () {
      const attempts = yield* Ref.make<ReadonlyArray<Attempt>>([]);

      const ended = yield* endedWith(
        inOwnWorld(
          Effect.gen(function* () {
            const api = yield* ClientOnboardingApi.clientInProcess;
            const clock = yield* HostClock;
            const queues = yield* HostQueues;
            yield* api.SaveProfile(sam, { profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
            yield* api.AcceptTerms(sam, {}, asSam);
            yield* clock.settle;

            yield* queues.failOnce({
              object: "Onboarding.ClientOnboardingAggregate/u-sam",
              queue: "outbox",
              step: "listRows",
            });

            yield* api.Submit(sam, {}, asSam);
          }),
          { script: [], attempts, host: {} },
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
            yield* api.SaveProfile(sam, { profile: { displayName: "Sam", countryCode: "MT" } }, asSam);
            yield* api.AcceptTerms(sam, {}, asSam);
            yield* api.Submit(sam, {}, asSam);
            yield* clock.settle;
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
        "Work handed to waitUntil did not settle in 10000 macrotasks: Onboarding.ClientOnboardingAggregate/u-sam",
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
