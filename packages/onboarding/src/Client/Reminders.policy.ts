import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";

import * as Domain from "@alchemy.run/domain";

import { TermsAccepted } from "./AcceptTerms.command.ts";
import { ChurnClient, Churned } from "./ChurnClient.command.ts";
import { churnExpiry } from "./churnExpiry.ts";
import { ClientOnboarding } from "./ClientOnboarding.aggregate.ts";
import { generationOf } from "./Generation.ts";
import { OnboardingResumed } from "./OnboardingResumed.event.ts";
import { RemindClient, ReminderStage } from "./RemindClient.command.ts";
import { ReminderOffsets } from "./ReminderOffsets.ts";
import { ProfileSaved } from "./SaveProfile.command.ts";
import { OnboardingStarted } from "./StartOnboarding.command.ts";

/** Policy that schedules onboarding reminders, churn, and optional post-churn workflow expiry. */
export class Reminders extends Domain.Policy(
  "Reminders",
  {
    from: ClientOnboarding,
    on: [OnboardingStarted, ProfileSaved, TermsAccepted, OnboardingResumed, Churned],
  },
  {
    description:
      "After each step that starts a reminder generation, arms its three reminders and its churn; after a churn, arms the workflow's expiry while it is still churned and the Worker sets an expiry period.",
  },
) {}

/** Layer that implements Reminders using the configured ReminderOffsets. */
export const RemindersLive = Reminders.toLayer(
  Effect.gen(function* () {
    const offsets = yield* ReminderOffsets;
    const onboardings = yield* ClientOnboarding;
    const churnAfter = Duration.sum(offsets.reminders["1m"], offsets.churnGrace);

    const armExpiry = Effect.fnUntraced(function* (
      source: Domain.Aggregate.Ref<typeof ClientOnboarding>,
      expireAfterChurn: Duration.Duration,
    ) {
      // A delivery from an aggregate carries no state (@alchemy.run/domain src/Kernel.ts:1000-1013), and the queue may
      // run one after later commits, so read the current churn.
      const current = yield* onboardings.get(source);

      yield* Option.match(churnExpiry(source.id, current, expireAfterChurn), {
        onNone: () => Effect.void,
        onSome: (expiry) => onboardings.schedule(expiry.command, expiry.options),
      });
    });

    return Effect.fn(function* (delivery) {
      const { source, event, envelope } = delivery;

      if (Predicate.isTagged(event, "Churned")) {
        yield* Option.match(offsets.expireAfterChurn, {
          onNone: () => Effect.void,
          onSome: (expireAfterChurn) => armExpiry(source, expireAfterChurn),
        });

        return;
      }

      const generation = generationOf(envelope);

      yield* Effect.forEach(
        ReminderStage.literals,
        (stage) =>
          onboardings.schedule(RemindClient.make({ userId: source.id, stage, generation }), {
            at: DateTime.addDuration(envelope.at, offsets.reminders[stage]),
            commandId: `remind:${stage}:${generation}`,
          }),
        { concurrency: 1, discard: true },
      );
      yield* onboardings.schedule(ChurnClient.make({ userId: source.id, generation }), {
        at: DateTime.addDuration(envelope.at, churnAfter),
        commandId: `churn:${generation}`,
      });
    });
  }),
);
