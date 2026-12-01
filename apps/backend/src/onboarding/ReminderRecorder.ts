import * as Alchemy from "alchemy";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";

import * as Cloudflare from "@alchemy.run/cloudflare";

import { MailMessage, MailUnavailable, Mailer, type MailerService } from "@pourover/mail";

export const ReminderRecords = Cloudflare.KV.Namespace("ReminderRecords");

export const RecordedReminder = Schema.Struct({
  ...MailMessage.fields,
  messageId: Schema.NonEmptyString,
  recordedAt: Schema.DateTimeUtc,
}).pipe(Schema.toCodecJson, Schema.fromJsonString);

export type RecordedReminder = typeof RecordedReminder.Type;

const encodeRecord = Schema.encodeEffect(RecordedReminder);

const recordedReminderKey = (record: Pick<RecordedReminder, "to" | "recordedAt" | "messageId">) =>
  `${record.to}/${DateTime.formatIso(record.recordedAt)}/${record.messageId}`;

const make = Effect.gen(function* () {
  const records = yield* Cloudflare.KV.WriteNamespace(ReminderRecords);
  const runtime = yield* Alchemy.RuntimeContext;

  const send = Effect.fn("Mailer.record")(function* (message: MailMessage) {
    const recordedAt = yield* DateTime.now;
    const nonce = yield* Random.nextIntBetween(0, 1_000_000_000);
    const messageId = `recorded-${DateTime.toEpochMillis(recordedAt)}-${nonce}`;
    const record = yield* encodeRecord({ ...message, messageId, recordedAt }).pipe(Effect.orDie);

    yield* records.put(recordedReminderKey({ to: message.to, recordedAt, messageId }), record).pipe(
      // oxlint-disable-next-line anti-slop/no-reprovide-ambient-service -- Mailer.send is typed without requirements (packages/mail/src/Mailer.ts:37) and runs in later policy deliveries, outside the layers around init, so the RuntimeContext read once at Worker init is provided per call (init-capture, AGENTS.md "Effect endpoint composition").
      Effect.provideService(Alchemy.RuntimeContext, runtime),
      Effect.mapError(() => MailUnavailable.make({})),
    );

    return { messageId };
  });

  return { send } satisfies MailerService;
});

export const RecordingMailer = Layer.effect(Mailer, make);
