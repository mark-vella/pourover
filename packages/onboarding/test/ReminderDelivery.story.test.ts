import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as InMemory from "@alchemy.run/domain/InMemory";
import { describe, expect, it } from "@effect/vitest";

import { AccountStatus } from "../src/AccountStatus.external.ts";
import { AcceptTerms } from "../src/Client/AcceptTerms.command.ts";
import { accountCaseTimings } from "../src/Client/AccountCase.ts";
import { AccountCaseAlert } from "../src/Client/AccountCaseAlert.external.ts";
import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { DeleteAccount } from "../src/Client/DeleteAccount.command.ts";
import { Generation } from "../src/Client/Generation.ts";
import { RemindClient, type ReminderStage } from "../src/Client/RemindClient.command.ts";
import { DeliveryKey, ReminderMail } from "../src/Client/ReminderMail.external.ts";
import { ReminderOffsets } from "../src/Client/ReminderOffsets.ts";
import { SaveProfile } from "../src/Client/SaveProfile.command.ts";
import { StopReminders } from "../src/Client/StopReminders.command.ts";
import { Submit } from "../src/Client/Submit.command.ts";
import { CurrentActor } from "../src/CurrentActor.context.ts";
import { Onboarding, onboardingHandlers } from "../src/Onboarding.model.ts";
import { UserId } from "../src/UserId.ts";
import { erasesEveryCase } from "./erasesEveryCase.ts";
import { errorLines, makeLogLines } from "./logLines.ts";
import { settle } from "./settle.ts";

const mail = (stage: ReminderStage, deliveryKey: string) => ({
  userId: UserId.make("u-sam"),
  stage,
  deliveryKey: DeliveryKey.make(deliveryKey),
});

const asSamDirectly = Effect.provideService(CurrentActor, {
  userId: "u-sam",
  role: "client",
  status: "created",
  sessionStartedAt: DateTime.makeUnsafe("2026-10-27T20:58:00Z"),
});

type Sent = ReturnType<typeof mail>;

const target = UserId.make("u-sam");

const generation = Generation.make(2);

const hostedOn = Effect.fnUntraced(function* (
  platform: ReturnType<typeof InMemory.make>,
  send: (args: Sent) => Effect.Effect<void>,
) {
  const hosted = yield* Layer.build(
    Onboarding.layer(
      onboardingHandlers("record", accountCaseTimings).pipe(
        Layer.provide([
          ReminderOffsets.layer,
          ReminderMail.toLayer(Effect.succeed({ send })),
          AccountStatus.toLayer(
            Effect.succeed({ markOnboarded: () => Effect.void, deleteAuthUser: () => Effect.void }),
          ),
          erasesEveryCase,
          AccountCaseAlert.toLayer(Effect.succeed({ raise: () => Effect.void })),
        ]),
      ),
    ).pipe(Layer.provide(platform.layer)),
  );

  const onboardings = Context.get(hosted, ClientOnboarding);

  yield* onboardings
    .send(SaveProfile.make({ userId: target, profile: { displayName: "Sam", countryCode: "MT" } }))
    .pipe(asSamDirectly);
  yield* onboardings.send(AcceptTerms.make({ userId: target })).pipe(asSamDirectly);

  return onboardings;
});

type LaterCommand = "submit" | "stop" | "delete";

const laterCommands = {
  submit: Submit.make({ userId: target }),
  stop: StopReminders.make({ userId: target }),
  delete: DeleteAccount.make({ userId: target }),
};

const deliveredLater = Effect.fnUntraced(function* (commands: ReadonlyArray<LaterCommand>) {
  const sent = yield* Ref.make<ReadonlyArray<Sent>>([]);
  const platform = InMemory.make({ manual: true, now: () => Date.parse("2026-10-27T21:00:00Z") });
  const onboardings = yield* hostedOn(platform, (args) => Ref.update(sent, (earlier) => [...earlier, args]));

  yield* onboardings.send(RemindClient.make({ userId: target, stage: "12h", generation }));
  yield* onboardings.send(RemindClient.make({ userId: target, stage: "1w", generation }));
  yield* Effect.forEach(commands, (command) => onboardings.send(laterCommands[command]).pipe(asSamDirectly), {
    concurrency: 1,
    discard: true,
  });

  const failures = yield* settle(platform.control);
  const mails = yield* Ref.get(sent);

  return { sent: mails, failures };
}, Effect.scoped);

describe("ReminderDelivery, delivered after later commits", () => {
  it.effect("sends each reminder whose generation is still incomplete when it runs", () =>
    Effect.gen(function* () {
      const delivered = yield* deliveredLater([]);

      expect(delivered).toStrictEqual({
        sent: [mail("12h", "ClientOnboarding/u-sam:3"), mail("1w", "ClientOnboarding/u-sam:4")],
        failures: [],
      });
    }),
  );

  it.effect("sends nothing for reminders that run after the submit", () =>
    Effect.gen(function* () {
      const delivered = yield* deliveredLater(["submit"]);

      expect(delivered).toStrictEqual({ sent: [], failures: [] });
    }),
  );

  it.effect("sends nothing for reminders that run after the client deleted their account", () =>
    Effect.gen(function* () {
      const delivered = yield* deliveredLater(["delete"]);

      expect(delivered).toStrictEqual({ sent: [], failures: [] });
    }),
  );

  it.effect("sends nothing for reminders that run after the client stopped them", () =>
    Effect.gen(function* () {
      const delivered = yield* deliveredLater(["stop"]);

      expect(delivered).toStrictEqual({ sent: [], failures: [] });
    }),
  );
});

describe("ReminderDelivery deadline", () => {
  it.effect("ends a delivery whose mail has not finished after 9 seconds, under the 10-second backstop", () => {
    const { lines, capture } = makeLogLines();

    return Effect.gen(function* () {
      const platform = InMemory.make({ manual: true, now: () => Date.parse("2026-10-27T21:00:00Z") });
      const onboardings = yield* hostedOn(platform, () => platform.control.suspended(Effect.never));

      yield* onboardings.send(RemindClient.make({ userId: target, stage: "12h", generation }));
      yield* platform.control.drain;
      yield* TestClock.adjust("8999 millis");
      const failuresAt8999ms = yield* settle(platform.control);
      const linesAt8999ms = errorLines(lines);
      yield* TestClock.adjust("1 milli");
      const failures = yield* settle(platform.control);

      const timedOut = (found: ReadonlyArray<unknown>) =>
        Array.map(
          found,
          (failure) => Cause.isCause(failure) && Predicate.isTagged(Cause.squash(failure), "TimeoutError"),
        );

      expect({
        failuresAt8999ms: timedOut(failuresAt8999ms),
        linesAt8999ms,
        failures: timedOut(failures),
        lines: errorLines(lines),
      }).toStrictEqual({
        failuresAt8999ms: [],
        linesAt8999ms: [],
        failures: [true],
        lines: [
          'level=ERROR message="Reminder delivery timed out" domain.policy=ReminderDelivery domain.key=ClientOnboarding/u-sam domain.source=ClientOnboarding/u-sam domain.seq=3 domain.event=ReminderDue userId=u-sam stage=12h deliveryKey=ClientOnboarding/u-sam:3',
          // Domain.InMemory's own line for the death (@alchemy.run/domain src/InMemory.ts:1295), which names no client.
          'level=ERROR message="policy ReminderDelivery failed"',
        ],
      });
    }).pipe(Effect.scoped, capture);
  });
});
