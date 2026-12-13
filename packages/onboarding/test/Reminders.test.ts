import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as InMemory from "@alchemy.run/domain/InMemory";
import { describe, expect, it } from "@effect/vitest";

import { AccountStatus } from "../src/AccountStatus.external.ts";
import { accountCaseTimings } from "../src/Client/AccountCase.ts";
import { AccountCaseAlert } from "../src/Client/AccountCaseAlert.external.ts";
import { CaseErasureResult, CaseStore } from "../src/Client/CaseStore.external.ts";
import { ChurnClient } from "../src/Client/ChurnClient.command.ts";
import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { ExpireWorkflow } from "../src/Client/ExpireWorkflow.command.ts";
import { Generation } from "../src/Client/Generation.ts";
import type { ReminderStage } from "../src/Client/RemindClient.command.ts";
import { ReminderMail } from "../src/Client/ReminderMail.external.ts";
import { ReminderOffsets } from "../src/Client/ReminderOffsets.ts";
import { SaveProfile } from "../src/Client/SaveProfile.command.ts";
import { StartOnboarding } from "../src/Client/StartOnboarding.command.ts";
import { CurrentActor } from "../src/CurrentActor.context.ts";
import { Onboarding, onboardingHandlers } from "../src/Onboarding.model.ts";
import type { Profile } from "../src/Profile.ts";
import { UserId } from "../src/UserId.ts";
import { holdDeliveries } from "./holdDeliveries.ts";
import { settle } from "./settle.ts";

const asSam = Effect.provideService(CurrentActor, { userId: "u-sam", role: "client", status: "created" });

const day = 24 * 60 * 60 * 1000;

const host = Effect.fnUntraced(function* (clock: { now: number }, churns: Array<number>) {
  const platform = InMemory.make({ manual: true, now: () => clock.now });
  const reminders = holdDeliveries("Reminders");
  const mailed: Array<ReminderStage> = [];

  const hosted = yield* Layer.build(
    Onboarding.layer(
      onboardingHandlers("record", accountCaseTimings).pipe(
        Layer.provide(
          Layer.mergeAll(
            ReminderOffsets.layer,
            ReminderMail.toLayer(Effect.succeed({ send: ({ stage }) => Effect.sync(() => void mailed.push(stage)) })),
            AccountStatus.toLayer(
              Effect.succeed({
                markOnboarded: () => Effect.void,
                deleteAuthUser: () => Effect.die("no account is deleted"),
              }),
            ),
            AccountCaseAlert.toLayer(Effect.succeed({ raise: () => Effect.void })),
            CaseStore.toLayer(
              Effect.succeed({
                erase: () => Effect.die("no account case opens"),
                eraseDeletion: () => Effect.die("no account is deleted"),
                eraseChurn: ({ generation }) =>
                  Effect.sync(() => churns.push(generation)).pipe(
                    Effect.as(
                      CaseErasureResult.cases.Erased.make({
                        counts: { events: 0, receipts: 0, outbox: 0, scheduled: 0, inbox: 0 },
                      }),
                    ),
                  ),
              }),
            ),
          ),
        ),
      ),
    ).pipe(Layer.provide(reminders.layer), Layer.provide(platform.layer)),
  );

  return {
    platform,
    onboardings: Context.get(hosted, ClientOnboarding),
    mailed,
    redeliver: reminders.redeliver,
    runsOf: reminders.runsOf,
  };
});

const target = UserId.make("u-sam");

const t0 = Date.parse("2026-10-27T09:00:00Z");

const afterStart = (duration: Duration.Duration) =>
  DateTime.toEpochMillis(DateTime.addDuration(DateTime.makeUnsafe(t0), duration));

const profile: Profile = { displayName: "Sam", countryCode: "MT" };

describe("Reminders on a Churned delivery that runs after later commits", () => {
  it.effect(
    "finds the workflow resumed: arms nothing for the old churn, and the later churn expires on its own clock",
    () =>
      Effect.gen(function* () {
        const clock = { now: t0 };
        const churns: Array<number> = [];
        const { platform, onboardings } = yield* host(clock, churns);

        yield* onboardings.send(SaveProfile.make({ userId: target, profile })).pipe(asSam);
        yield* settle(platform.control);
        clock.now = t0 + 31 * day;
        yield* onboardings.send(ChurnClient.make({ userId: target, generation: Generation.make(1) }));
        clock.now = t0 + 70 * day;
        yield* onboardings.send(StartOnboarding.make({ userId: target })).pipe(asSam);
        const resumed = yield* onboardings.get(target);
        yield* settle(platform.control);
        clock.now = t0 + 90 * day + 1000;
        yield* settle(platform.control);
        const afterOldPeriod = yield* onboardings.get(target);
        clock.now = t0 + 101 * day;
        yield* settle(platform.control);
        const rechurned = yield* onboardings.get(target);
        clock.now = t0 + 160 * day - 1;
        yield* settle(platform.control);
        const justBefore = yield* onboardings.get(target);
        clock.now = t0 + 160 * day;
        yield* settle(platform.control);
        const expired = yield* onboardings.get(target);

        expect({
          resumed: resumed._tag,
          afterOldPeriod: afterOldPeriod._tag,
          rechurned: rechurned._tag,
          justBefore: justBefore._tag,
          expired: expired._tag,
          churns,
          failures: platform.control.failures.length,
        }).toStrictEqual({
          resumed: "NeedsTerms",
          afterOldPeriod: "NeedsTerms",
          rechurned: "Churned",
          justBefore: "Churned",
          expired: "NotStarted",
          churns: [3],
          failures: 0,
        });
      }).pipe(Effect.scoped),
  );

  it.effect("finds a later churn: arms that churn's job at that churn's time, once", () =>
    Effect.gen(function* () {
      const clock = { now: t0 };
      const churns: Array<number> = [];
      const { platform, onboardings } = yield* host(clock, churns);

      yield* onboardings.send(SaveProfile.make({ userId: target, profile })).pipe(asSam);
      yield* settle(platform.control);
      clock.now = t0 + 31 * day;
      yield* onboardings.send(ChurnClient.make({ userId: target, generation: Generation.make(1) }));
      clock.now = t0 + 32 * day;
      yield* onboardings.send(StartOnboarding.make({ userId: target })).pipe(asSam);
      clock.now = t0 + 40 * day;
      yield* onboardings.send(ChurnClient.make({ userId: target, generation: Generation.make(3) }));
      const churnedTwice = yield* onboardings.get(target);
      yield* settle(platform.control);
      clock.now = t0 + 90 * day + 1000;
      yield* settle(platform.control);
      const atFirstPeriod = yield* onboardings.get(target);
      clock.now = t0 + 99 * day - 1;
      yield* settle(platform.control);
      const justBefore = yield* onboardings.get(target);
      clock.now = t0 + 99 * day;
      yield* settle(platform.control);
      const expired = yield* onboardings.get(target);

      expect({
        churnedTwice: churnedTwice._tag,
        atFirstPeriod: atFirstPeriod._tag,
        justBefore: justBefore._tag,
        expired: expired._tag,
        churns,
        failures: platform.control.failures.length,
      }).toStrictEqual({
        churnedTwice: "Churned",
        atFirstPeriod: "Churned",
        justBefore: "Churned",
        expired: "NotStarted",
        churns: [3],
        failures: 0,
      });
    }).pipe(Effect.scoped),
  );

  it.effect("replaces an expire:1 an activity armed with the churn's later time", () =>
    Effect.gen(function* () {
      const clock = { now: t0 };
      const churns: Array<number> = [];
      const { platform, onboardings } = yield* host(clock, churns);

      yield* onboardings.send(SaveProfile.make({ userId: target, profile })).pipe(asSam);
      yield* onboardings.schedule(ExpireWorkflow.make({ userId: target, generation: Generation.make(1) }), {
        at: DateTime.makeUnsafe(t0 + 90 * day),
        commandId: "expire:1",
      });
      yield* settle(platform.control);
      clock.now = t0 + 41 * day;
      yield* settle(platform.control);
      const churned = yield* onboardings.get(target);
      clock.now = t0 + 90 * day + 1000;
      yield* settle(platform.control);
      const atOldTime = yield* onboardings.get(target);
      clock.now = t0 + 100 * day;
      yield* settle(platform.control);
      const atNewTime = yield* onboardings.get(target);

      expect({ churned: churned._tag, atOldTime: atOldTime._tag, atNewTime: atNewTime._tag, churns }).toStrictEqual({
        churned: "Churned",
        atOldTime: "Churned",
        atNewTime: "NotStarted",
        churns: [1],
      });
    }).pipe(Effect.scoped),
  );
});

describe("Reminders redelivered", () => {
  it.effect("mails each reminder once when the activity that armed it is delivered again after it fired", () =>
    Effect.gen(function* () {
      const clock = { now: t0 };
      const { platform, onboardings, mailed, redeliver, runsOf } = yield* host(clock, []);

      yield* onboardings.send(StartOnboarding.make({ userId: target })).pipe(asSam);
      yield* settle(platform.control);
      clock.now = afterStart(Duration.hours(12));
      yield* settle(platform.control);

      yield* redeliver(1);
      yield* settle(platform.control);
      clock.now = afterStart(Duration.sum(Duration.hours(12), Duration.seconds(1)));
      yield* settle(platform.control);
      const afterRedelivery = [...mailed];
      clock.now = afterStart(Duration.days(7));
      yield* settle(platform.control);

      expect({
        startRuns: runsOf(1),
        afterRedelivery,
        mailed,
        failures: platform.control.failures.length,
      }).toStrictEqual({
        startRuns: 2,
        afterRedelivery: ["12h"],
        mailed: ["12h", "1w"],
        failures: 0,
      });
    }).pipe(Effect.scoped),
  );
});
