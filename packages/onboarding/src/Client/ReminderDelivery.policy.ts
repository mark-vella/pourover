import * as Effect from "effect/Effect";

import * as Domain from "@alchemy.run/domain";

import { ClientOnboarding, isRemindable } from "./ClientOnboarding.aggregate.ts";
import { ReminderDue } from "./RemindClient.command.ts";
import { ReminderMail, deliveryKeyOf } from "./ReminderMail.external.ts";

/** Policy that sends each due onboarding reminder while its generation remains remindable. */
export class ReminderDelivery extends Domain.Policy(
  "ReminderDelivery",
  {
    from: ClientOnboarding,
    on: [ReminderDue],
  },
  {
    description:
      "Mails each due reminder while its generation is still remindable, and acknowledges one that can never be delivered.",
  },
) {}

/** Layer that implements ReminderDelivery with a 9-second per-delivery timeout and swallows undeliverable failures. */
export const ReminderDeliveryLive = ReminderDelivery.toLayer(
  Effect.gen(function* () {
    const reminderMail = yield* ReminderMail;
    const onboardings = yield* ClientOnboarding;

    return Effect.fn(
      function* (delivery) {
        const { source, event, envelope } = delivery;
        // A queue drain runs the rows it listed earlier, after any later commit (patched @alchemy.run/domain
        // src/DurableObjects.ts:699), and a delivery carries no state, so read the current one.
        const current = yield* onboardings.get(source);

        if (!isRemindable(current, event.generation)) {
          return;
        }

        yield* reminderMail
          .send({ userId: source.id, stage: event.stage, deliveryKey: deliveryKeyOf(envelope) })
          .pipe(Effect.catchTag("ReminderUndeliverable", () => Effect.void));
      },
      // Kept at 9 seconds (past the mail adapter's own 8-second deadline) so each delivery attempt stays bounded;
      // beta.88 has no 10-second backstop and redelivers a failed attempt 2 seconds after it ends, while the claim's
      // 2-second recovery wake starts no second run while the first holds the object's alarm.
      Effect.timeout("9 seconds"),
      // Domain annotates the line with the delivery's domain.key, domain.seq and domain.event (@alchemy.run/domain
      // src/Kernel.ts:187-191, :2450-2454); userId, stage and deliveryKey are the fields `Reminder not sent` names.
      (effect, delivery) =>
        Effect.tapErrorTag(effect, "TimeoutError", () =>
          Effect.logError("Reminder delivery timed out").pipe(
            Effect.annotateLogs({
              userId: delivery.source.id,
              stage: delivery.event.stage,
              deliveryKey: deliveryKeyOf(delivery.envelope),
            }),
          ),
        ),
      Effect.orDie,
    );
  }),
);
