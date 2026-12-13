import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as InMemory from "@alchemy.run/domain/InMemory";
import { describe, expect, it } from "@effect/vitest";

import { AccountNotWritable, AccountStatus } from "../src/AccountStatus.external.ts";
import { AcceptTerms } from "../src/Client/AcceptTerms.command.ts";
import { accountCaseTimings } from "../src/Client/AccountCase.ts";
import { AccountCaseAlert, type AccountCaseAlertStage } from "../src/Client/AccountCaseAlert.external.ts";
import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { caseOf } from "../src/Client/ClientOnboardingState.ts";
import { ReminderMail } from "../src/Client/ReminderMail.external.ts";
import { ReminderOffsets } from "../src/Client/ReminderOffsets.ts";
import { SaveProfile } from "../src/Client/SaveProfile.command.ts";
import { Submit } from "../src/Client/Submit.command.ts";
import { CurrentActor } from "../src/CurrentActor.context.ts";
import { Onboarding, onboardingHandlers } from "../src/Onboarding.model.ts";
import { UserId } from "../src/UserId.ts";
import { erasesEveryCase } from "./erasesEveryCase.ts";
import { holdDeliveries } from "./holdDeliveries.ts";
import { settle } from "./settle.ts";

const asSam = Effect.provideService(CurrentActor, { userId: "u-sam", role: "client", status: "created" });

const target = UserId.make("u-sam");

const submittedAt = DateTime.makeUnsafe("2026-10-27T10:00:00Z");

const afterSubmit = (duration: Duration.Duration) =>
  DateTime.toEpochMillis(DateTime.addDuration(submittedAt, duration));

describe("AccountCaseRetention redelivered", () => {
  it.effect("raises the review alert once when the case's opening event is delivered again after the review", () =>
    Effect.gen(function* () {
      const clock = { now: DateTime.toEpochMillis(submittedAt) };
      const alerts: Array<AccountCaseAlertStage> = [];
      const platform = InMemory.make({ manual: true, now: () => clock.now });
      const retention = holdDeliveries("AccountCaseRetention");

      const hosted = yield* Layer.build(
        Onboarding.layer(
          onboardingHandlers("record", accountCaseTimings).pipe(
            Layer.provide(
              Layer.mergeAll(
                ReminderOffsets.layer,
                ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void })),
                AccountStatus.toLayer(
                  Effect.succeed({
                    markOnboarded: () => Effect.fail(AccountNotWritable.make({ reason: "missing-user" })),
                    deleteAuthUser: () => Effect.die("no account is deleted"),
                  }),
                ),
                erasesEveryCase,
                AccountCaseAlert.toLayer(
                  Effect.succeed({ raise: ({ stage }) => Effect.sync(() => void alerts.push(stage)) }),
                ),
              ),
            ),
          ),
        ).pipe(Layer.provide(retention.layer), Layer.provide(platform.layer)),
      );

      const onboardings = Context.get(hosted, ClientOnboarding);

      yield* onboardings
        .send(SaveProfile.make({ userId: target, profile: { displayName: "Sam", countryCode: "MT" } }))
        .pipe(asSam);
      yield* onboardings.send(AcceptTerms.make({ userId: target })).pipe(asSam);
      yield* onboardings.send(Submit.make({ userId: target })).pipe(asSam);
      yield* settle(platform.control);
      const opened = yield* onboardings.get(target);
      clock.now = afterSubmit(Duration.days(7));
      yield* settle(platform.control);

      yield* retention.redeliver(4);
      yield* settle(platform.control);
      clock.now = afterSubmit(Duration.sum(Duration.days(7), Duration.seconds(1)));
      yield* settle(platform.control);
      const afterRedelivery = [...alerts];
      clock.now = afterSubmit(Duration.days(28));
      yield* settle(platform.control);

      expect({
        opened: Option.getOrUndefined(caseOf(opened)),
        openingRuns: retention.runsOf(4),
        afterRedelivery,
        alerts,
        failures: platform.control.failures.length,
      }).toStrictEqual({
        opened: { openedAt: DateTime.makeUnsafe("2026-10-27T10:00:00Z"), openedSeq: 4 },
        openingRuns: 2,
        afterRedelivery: ["review"],
        alerts: ["review", "final-notice"],
        failures: 0,
      });
    }).pipe(Effect.scoped),
  );
});
