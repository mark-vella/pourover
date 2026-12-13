import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ClientOnboarding } from "@pourover/onboarding/Client/ClientOnboarding.aggregate";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

import { HostClock, layer as inProcessCloudflare } from "../support/InProcessCloudflare.ts";
import * as RetentionWorld from "./retention/RetentionWorld.ts";
import { ScenarioDriver, notArrived } from "./ScenarioDriver.ts";

const pollEvery = Duration.millis(200);

/**
 * Virtual-clock duration `settle` advances past the chain of alarms a command starts, each due 1 ms after the commit
 * that staged it (`reconcileDurableObjectAlarm` in alchemy src/Workers/Workerd/DurableObjectAlarmStorage.ts), as a
 * Domain queue drains only from its alarm.
 */
const settleFor = Duration.millis(10);

const userRecordsJson = Schema.toCodecJson(RetentionWorld.UserRecords);

/**
 * Captures a fresh JSON-cloned snapshot of a user's recorded world state so fast and full drivers observe identical data.
 */
const snapshotOf = (records: RetentionWorld.Records, userId: string) =>
  Effect.suspend(() =>
    Function.pipe(RetentionWorld.recordsOf(records, userId), Schema.encodeEffect(userRecordsJson)),
  ).pipe(Effect.flatMap(Schema.decodeEffect(userRecordsJson)), Effect.orDie);

/** Builds one world's records and services on the in-process host for the fast driver and drift tests. */
export const fastWorld = (records: RetentionWorld.Records, name: RetentionWorld.WorldName) =>
  RetentionWorld.world(records, name).pipe(Layer.provideMerge(inProcessCloudflare));

/** Creates the fast `ScenarioDriver` layer over a world built with {@link fastWorld} on `records`. */
export const fastDriverOver = (records: RetentionWorld.Records) =>
  Layer.effect(
    ScenarioDriver,
    Effect.gen(function* () {
      const api = yield* ClientOnboardingApi.clientInProcess;
      const clock = yield* HostClock;
      const onboardings = yield* ClientOnboarding;

      const services = yield* Effect.context<
        | Effect.Services<ReturnType<typeof RetentionWorld.retry>>
        | Effect.Services<ReturnType<typeof RetentionWorld.residue>>
        | Effect.Services<ReturnType<typeof RetentionWorld.eraseVersionZero>>
      >();

      return ScenarioDriver.of({
        api,
        settle: clock.advanceBy({ duration: settleFor }),
        state: (input) => onboardings.get(UserId.make(input.userId)),
        records: (input) => snapshotOf(records, input.userId),
        retry: (input) => RetentionWorld.retry(input).pipe(Effect.provideContext(services)),
        release: (input) => Effect.sync(() => void records.released.add(input.userId)),
        residue: (input) => RetentionWorld.residue(input).pipe(Effect.orDie, Effect.provideContext(services)),
        deliverToVersionZero: (input) =>
          RetentionWorld.deliverToVersionZero(records, input).pipe(Effect.asVoid, Effect.orDie),
        eraseVersionZero: (input) =>
          RetentionWorld.eraseVersionZero(records, input).pipe(Effect.provideContext(services)),
        until: Effect.fnUntraced(function* <A, E, R>(input: {
          readonly read: Effect.Effect<A, E, R>;
          readonly done: (value: A) => boolean;
          readonly within: Duration.Input;
        }) {
          const { read, done, within } = input;
          // `within` bounds the time between reads only; a read that never returns is not cut short.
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
              return yield* Effect.die(notArrived(bound, Option.some(value)));
            }

            yield* clock.advanceBy({ duration: pollEvery });
          }
        }),
      });
    }),
  );

/** Creates the fast `ScenarioDriver` layer backed by fresh records on the in-process host's virtual clock. */
export const fastDriver = (name: RetentionWorld.WorldName) => {
  const records = RetentionWorld.freshRecords();

  return fastDriverOver(records).pipe(Layer.provideMerge(fastWorld(records, name)));
};
