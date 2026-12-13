import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as TestClock from "effect/testing/TestClock";

import * as InMemory from "@alchemy.run/domain/InMemory";
import { describe, expect, it } from "@effect/vitest";

import { AccountStatus, AccountUpdateFailed } from "../src/AccountStatus.external.ts";
import { AcceptTerms } from "../src/Client/AcceptTerms.command.ts";
import { accountCaseTimings } from "../src/Client/AccountCase.ts";
import { AccountCaseAlert } from "../src/Client/AccountCaseAlert.external.ts";
import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { ReminderMail } from "../src/Client/ReminderMail.external.ts";
import { ReminderOffsets } from "../src/Client/ReminderOffsets.ts";
import { SaveProfile } from "../src/Client/SaveProfile.command.ts";
import { Submit } from "../src/Client/Submit.command.ts";
import { CurrentActor } from "../src/CurrentActor.context.ts";
import { Onboarding, onboardingHandlers } from "../src/Onboarding.model.ts";
import { UserId } from "../src/UserId.ts";
import { erasesEveryCase } from "./erasesEveryCase.ts";
import { holdDeliveries } from "./holdDeliveries.ts";
import { errorLines, makeLogLines } from "./logLines.ts";
import { settle } from "./settle.ts";

const asSam = Effect.provideService(CurrentActor, { userId: "u-sam", role: "client", status: "created" });

const target = UserId.make("u-sam");

const submittedAt = DateTime.makeUnsafe("2026-10-27T10:00:00Z");

const afterSubmit = (duration: Duration.Duration) =>
  DateTime.toEpochMillis(DateTime.addDuration(submittedAt, duration));

describe("AccountWrite redelivered after its recheck fired", () => {
  it.effect("writes the account again without firing the recheck again, and the next recheck completes it", () =>
    Effect.gen(function* () {
      const clock = { now: DateTime.toEpochMillis(submittedAt) };
      const writes = { attempts: 0, failing: true };
      const platform = InMemory.make({ manual: true, now: () => clock.now });
      const accountWrite = holdDeliveries("AccountWrite");

      const accountStatus = AccountStatus.toLayer(
        Effect.succeed({
          markOnboarded: () =>
            Effect.suspend(() => {
              writes.attempts += 1;

              return writes.failing ? Effect.fail(AccountUpdateFailed.make({})) : Effect.void;
            }),
          deleteAuthUser: () => Effect.die("no account is deleted"),
        }),
      );

      const hosted = yield* Layer.build(
        Onboarding.layer(
          onboardingHandlers("record", accountCaseTimings).pipe(
            Layer.provide(
              Layer.mergeAll(
                ReminderOffsets.layer,
                ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void })),
                accountStatus,
                erasesEveryCase,
                AccountCaseAlert.toLayer(Effect.succeed({ raise: () => Effect.void })),
              ),
            ),
          ),
        ).pipe(Layer.provide(accountWrite.layer), Layer.provide(platform.layer)),
      );

      const onboardings = Context.get(hosted, ClientOnboarding);

      yield* onboardings
        .send(SaveProfile.make({ userId: target, profile: { displayName: "Sam", countryCode: "MT" } }))
        .pipe(asSam);
      yield* onboardings.send(AcceptTerms.make({ userId: target })).pipe(asSam);
      const submitted = yield* onboardings.send(Submit.make({ userId: target })).pipe(asSam);
      yield* settle(platform.control);
      clock.now = afterSubmit(Duration.minutes(2));
      yield* settle(platform.control);
      const beforeRedelivery = writes.attempts;

      yield* accountWrite.redeliver(submitted.version);
      yield* settle(platform.control);
      const afterRedelivery = writes.attempts;
      const pending = yield* onboardings.get(target);
      writes.failing = false;
      clock.now = afterSubmit(Duration.minutes(4));
      yield* settle(platform.control);
      const completed = yield* onboardings.get(target);

      expect({
        submitRuns: accountWrite.runsOf(submitted.version),
        attempts: [beforeRedelivery, afterRedelivery, writes.attempts],
        pending: pending._tag,
        completed: completed._tag,
      }).toStrictEqual({
        submitRuns: 2,
        attempts: [2, 3, 4],
        pending: "Finishing",
        completed: "Completed",
      });
    }).pipe(Effect.scoped),
  );
});

describe("AccountWrite deadline", () => {
  it.effect("ends a delivery whose account write has not finished after 50 seconds, under the 60-second lease", () => {
    const { lines, capture } = makeLogLines();

    return Effect.gen(function* () {
      const platform = InMemory.make({ manual: true, now: () => DateTime.toEpochMillis(submittedAt) });

      const hosted = yield* Layer.build(
        Onboarding.layer(
          onboardingHandlers("record", accountCaseTimings).pipe(
            Layer.provide(
              Layer.mergeAll(
                ReminderOffsets.layer,
                ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void })),
                AccountStatus.toLayer(
                  Effect.succeed({
                    markOnboarded: () => platform.control.suspended(Effect.never),
                    deleteAuthUser: () => Effect.die("no account is deleted"),
                  }),
                ),
                erasesEveryCase,
                AccountCaseAlert.toLayer(Effect.succeed({ raise: () => Effect.void })),
              ),
            ),
          ),
        ).pipe(Layer.provide(platform.layer)),
      );

      const onboardings = Context.get(hosted, ClientOnboarding);

      yield* onboardings
        .send(SaveProfile.make({ userId: target, profile: { displayName: "Sam", countryCode: "MT" } }))
        .pipe(asSam);
      yield* onboardings.send(AcceptTerms.make({ userId: target })).pipe(asSam);
      yield* onboardings.send(Submit.make({ userId: target })).pipe(asSam);
      yield* settle(platform.control);
      yield* TestClock.adjust("49999 millis");
      const failuresAt49999ms = yield* settle(platform.control);
      const linesAt49999ms = errorLines(lines);
      yield* TestClock.adjust("1 milli");
      const failures = yield* settle(platform.control);

      const timedOut = (found: ReadonlyArray<unknown>) =>
        Array.map(
          found,
          (failure) => Cause.isCause(failure) && Predicate.isTagged(Cause.squash(failure), "TimeoutError"),
        );

      expect({
        failuresAt49999ms: timedOut(failuresAt49999ms),
        linesAt49999ms,
        failures: timedOut(failures),
        lines: errorLines(lines),
      }).toStrictEqual({
        failuresAt49999ms: [],
        linesAt49999ms: [],
        failures: [true],
        lines: [
          'level=ERROR message="Account write delivery timed out" domain.policy=AccountWrite domain.key=ClientOnboarding/u-sam domain.source=ClientOnboarding/u-sam domain.seq=3 domain.event=OnboardingSubmitted userId=u-sam',
          // Domain.InMemory's own line for the death (@alchemy.run/domain src/InMemory.ts:1295), which names no client.
          'level=ERROR message="policy AccountWrite failed"',
        ],
      });
    }).pipe(Effect.scoped, capture);
  });
});
