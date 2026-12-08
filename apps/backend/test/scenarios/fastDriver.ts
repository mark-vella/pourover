import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ClientOnboarding } from "@pourover/onboarding/Client/ClientOnboarding.aggregate";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

import { HostClock, layer as inProcessCloudflare } from "../support/InProcessCloudflare.ts";
import {
  type Records,
  UserRecords,
  type WorldName,
  deliverToVersionZero,
  eraseVersionZero,
  freshRecords,
  recordsOf,
  residue,
  retry,
  world,
} from "./retention/RetentionWorld.ts";
import { ScenarioDriver, notArrived } from "./ScenarioDriver.ts";

const pollEvery = Duration.millis(200);

/**
 * How far `settle` moves the virtual clock: past the chain of alarms a command starts, each due 1 ms after the commit
 * that staged it (`reconcileDurableObjectAlarm` in alchemy src/Workers/Workerd/DurableObjectAlarmStorage.ts), as a
 * Domain queue drains only from its alarm.
 */
const settleFor = Duration.millis(10);

const userRecordsJson = Schema.toCodecJson(UserRecords);

/**
 * A copy of what the world recorded, made through the JSON codec the full driver decodes with, so a scenario reads
 * the same snapshot in both modes rather than arrays the world goes on writing. Each run of the effect reads afresh,
 * as each full-mode read is a new request.
 */
const snapshotOf = (records: Records, userId: string) =>
  Effect.suspend(() => Schema.encodeEffect(userRecordsJson)(recordsOf(records, userId))).pipe(
    Effect.flatMap(Schema.decodeEffect(userRecordsJson)),
    Effect.orDie,
  );

/** One world's records and services on the in-process host, for the fast driver and for the full driver's drift test. */
export const fastWorld = (records: Records, name: WorldName) =>
  world(records, name).pipe(Layer.provideMerge(inProcessCloudflare));

/** The fast driver over a world built with {@link fastWorld} on `records`. */
export const fastDriverOver = (records: Records) =>
  Layer.effect(
    ScenarioDriver,
    Effect.gen(function* () {
      const api = yield* ClientOnboardingApi.clientInProcess;
      const clock = yield* HostClock;
      const onboardings = yield* ClientOnboarding;

      const services = yield* Effect.context<
        | Effect.Services<ReturnType<typeof retry>>
        | Effect.Services<ReturnType<typeof residue>>
        | Effect.Services<ReturnType<typeof eraseVersionZero>>
      >();

      return ScenarioDriver.of({
        api,
        settle: clock.advanceBy({ duration: settleFor }),
        state: ({ userId }) => onboardings.get(UserId.make(userId)),
        records: ({ userId }) => snapshotOf(records, userId),
        retry: (input) => retry(input).pipe(Effect.provideContext(services)),
        release: ({ userId }) => Effect.sync(() => void records.released.add(userId)),
        residue: (input) => residue(input).pipe(Effect.orDie, Effect.provideContext(services)),
        deliverToVersionZero: (input) => deliverToVersionZero(records, input).pipe(Effect.asVoid, Effect.orDie),
        eraseVersionZero: (input) => eraseVersionZero(records, input).pipe(Effect.provideContext(services)),
        until: Effect.fnUntraced(function* <A, E, R>({
          read,
          done,
          within,
        }: {
          readonly read: Effect.Effect<A, E, R>;
          readonly done: (value: A) => boolean;
          readonly within: Duration.Input;
        }) {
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

/** The fast driver: a fresh world on the in-process host per case, on its virtual clock. */
export const fastDriver = (name: WorldName) => {
  const records = freshRecords();

  return fastDriverOver(records).pipe(Layer.provideMerge(fastWorld(records, name)));
};
