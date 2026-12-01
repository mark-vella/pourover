import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { ReminderStage } from "./RemindClient.command.ts";

/** Names one `ReminderDue` delivery, `<stream>:<seq>`, the same on every redelivery of that event. */
export const DeliveryKey = Schema.NonEmptyString.pipe(Schema.brand("DeliveryKey"));

export type DeliveryKey = typeof DeliveryKey.Type;

export const deliveryKeyOf = (envelope: Pick<Domain.Aggregate.Envelope, "stream" | "seq">): DeliveryKey =>
  DeliveryKey.make(`${envelope.stream}:${envelope.seq}`);

/** Sending again cannot succeed: the user has no contact, or the provider refused the message. */
export class ReminderUndeliverable extends Schema.TaggedError<
  ReminderUndeliverable,
  { readonly brand: unique symbol }
>()("ReminderUndeliverable", { reason: Schema.Literals(["no-contact", "rejected"]) }) {}

/** The same reminder may be sent if tried again later. */
export class ReminderMailUnavailable extends Schema.TaggedError<
  ReminderMailUnavailable,
  { readonly brand: unique symbol }
>()("ReminderMailUnavailable", {}) {}

export class ReminderMail extends Domain.ExternalSystem(
  "ReminderMail",
  {
    send: {
      args: { userId: UserId, stage: ReminderStage, deliveryKey: DeliveryKey },
      error: Schema.Union([ReminderUndeliverable, ReminderMailUnavailable]),
    },
  },
  { description: "Sends a client the reminder mail of one stage." },
) {}
