import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { describe, expect, it } from "@effect/vitest";

import { AccountStatus } from "@pourover/onboarding/AccountStatus.external";
import { accountCaseTimings } from "@pourover/onboarding/Client/AccountCase";
import { CaseStore } from "@pourover/onboarding/Client/CaseStore.external";
import { ClientOnboarding } from "@pourover/onboarding/Client/ClientOnboarding.aggregate";
import { ReminderMail } from "@pourover/onboarding/Client/ReminderMail.external";
import { ReminderOffsets } from "@pourover/onboarding/Client/ReminderOffsets";
import { makeClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

import { ActorLookup } from "../../src/auth/ActorLookup.ts";
import { AccountCaseAlertLive } from "../../src/onboarding/AccountCaseAlert.ts";
import { composeOnboarding } from "../../src/onboarding/composeOnboarding.ts";
import { HostClock, HostQueues, layer as inProcessCloudflare } from "../support/InProcessCloudflare.ts";

const sam = UserId.make("u-sam");

const asSam = { headers: { cookie: "session=u-sam" } };

const profile = { displayName: "Sam", countryCode: "MT" } as const;

/** The Reminders policy's object for Sam's workflow, which marks each delivery it accepts as `seen:`. */
const remindersPolicy = "Onboarding.Domain/Onboarding.RemindersPolicy/ClientOnboarding/u-sam";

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
  Layer.mock(AccountStatus, {}),
  Layer.mock(CaseStore, {}),
);

const world = composeOnboarding("retry", accountCaseTimings).pipe(
  Layer.provide(adapters),
  Layer.provideMerge(inProcessCloudflare),
);

describe("the Onboarding entries' Domain platform", () => {
  it.layer(world)((inWorld) => {
    inWorld.effect(
      "keeps a command's receipt past 30 days and a policy's delivery marks past 7, so a resend gets its first receipt",
      () =>
        Effect.gen(function* () {
          const api = yield* ClientOnboardingApi.clientInProcess;
          const clock = yield* HostClock;
          const queues = yield* HostQueues;
          const onboardings = yield* ClientOnboarding;
          const commandId = yield* makeClientCommandId(sam);

          const saved = yield* api.SaveProfile({ userId: sam, profile }, { commandId, ...asSam });
          yield* clock.advanceBy({ duration: Duration.seconds(1) });
          const markedFirst = yield* queues.queueOf({ object: remindersPolicy, queue: "inbox" });

          // Past every reminder and the churn a day after the last, each a commit that prunes receipts older than their
          // window, and each delivery to Reminders one that prunes its marks (`makeAging` in @alchemy.run/domain
          // src/DurableObjects.ts).
          yield* clock.advanceBy({ duration: Duration.days(32) });
          const markedLater = yield* queues.queueOf({ object: remindersPolicy, queue: "inbox" });
          const churned = yield* onboardings.get(sam);
          const resent = yield* api.SaveProfile({ userId: sam, profile }, { commandId, ...asSam });

          expect({
            saved: saved.version,
            markedFirst: markedFirst.seen,
            churned: churned._tag,
            markedLater: markedLater.seen,
            resent: resent.version,
          }).toStrictEqual({
            saved: 1,
            markedFirst: [{ source: "ClientOnboarding/u-sam", seq: 1 }],
            churned: "Churned",
            markedLater: [
              { source: "ClientOnboarding/u-sam", seq: 1 },
              { source: "ClientOnboarding/u-sam", seq: 5 },
            ],
            resent: 1,
          });
        }),
    );
  });
});
