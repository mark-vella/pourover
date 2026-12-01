import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect, it } from "@effect/vitest";

import { EmailAddress, type MailMessage, MailUnavailable, Mailer } from "@pourover/mail";

import { RecordedReminder, RecordingMailer } from "../../src/onboarding/ReminderRecorder.ts";

const runtime: Alchemy.BaseRuntimeContext = {
  Type: "Cloudflare.Worker",
  id: "Onboarding",
  env: {},
  get: () => Effect.undefined,
  set: (id) => Effect.succeed(id),
};

const fakeKv = (stored: Map<string, string>, failing = false) =>
  Layer.succeed(Cloudflare.KV.WriteNamespace, (namespace: Cloudflare.KV.Namespace | Cloudflare.KV.InstantNamespace) =>
    Effect.succeed({
      put: (key: string, value: string | ArrayBuffer | ArrayBufferView | ReadableStream) =>
        failing
          ? Effect.fail(
              new Cloudflare.KV.NamespaceError({ message: "KV unavailable", cause: new Error("KV unavailable") }),
            )
          : Predicate.isString(value)
            ? Effect.sync(() => void stored.set(`${namespace.LogicalId}/${key}`, value))
            : Effect.die("the fake stores text values only"),
      delete: (key: string) => Effect.sync(() => void stored.delete(`${namespace.LogicalId}/${key}`)),
    }),
  );

const stack = Layer.mergeAll(
  Layer.succeed(Alchemy.Stack, { name: "Pourover", stage: "test", resources: {}, bindings: {}, actions: {} }),
  Layer.succeed(Cloudflare.Providers, { kind: "ProviderCollection", get: () => undefined, providers: {} }),
  Layer.succeed(Alchemy.RuntimeContext, runtime),
);

const recordingMailer = (stored: Map<string, string>, failing = false) =>
  Layer.build(RecordingMailer.pipe(Layer.provide(Layer.mergeAll(stack, fakeKv(stored, failing))))).pipe(
    Effect.map((services) => Context.get(services, Mailer)),
  );

const reminder = (subject: string): MailMessage => ({
  to: EmailAddress.make("sam@example.com"),
  subject,
  text: `${subject}\n`,
  html: `<p>${subject}</p>`,
});

const decodeRecord = Schema.decodeUnknownEffect(RecordedReminder);

it.effect("records each reminder under its recipient and record time, in send order, and sends nothing", () =>
  Effect.gen(function* () {
    yield* DateTime.makeUnsafe("2026-10-27T21:00:00.000Z").pipe(DateTime.toEpochMillis, TestClock.setTime);
    const stored = new Map<string, string>();
    const mailer = yield* recordingMailer(stored);

    const first = yield* mailer.send(reminder("Finish setting up your Pourover account"));
    yield* TestClock.adjust("7 days");
    const second = yield* mailer.send(reminder("Your Pourover account is almost ready"));

    const keys = Array.sort([...stored.keys()], Order.String);
    const records = yield* Effect.forEach(keys, (key) => decodeRecord(stored.get(key)), { concurrency: 1 });

    expect({ keys, records }).toStrictEqual({
      keys: [
        `ReminderRecords/sam@example.com/2026-10-27T21:00:00.000Z/${first.messageId}`,
        `ReminderRecords/sam@example.com/2026-11-03T21:00:00.000Z/${second.messageId}`,
      ],
      records: [
        {
          ...reminder("Finish setting up your Pourover account"),
          messageId: first.messageId,
          recordedAt: DateTime.makeUnsafe("2026-10-27T21:00:00.000Z"),
        },
        {
          ...reminder("Your Pourover account is almost ready"),
          messageId: second.messageId,
          recordedAt: DateTime.makeUnsafe("2026-11-03T21:00:00.000Z"),
        },
      ],
    });
    expect(first.messageId).not.toBe(second.messageId);
  }).pipe(Effect.scoped),
);

it.effect("reports a failed KV write as unavailable mail, so the policy redelivers the reminder", () =>
  Effect.gen(function* () {
    const mailer = yield* recordingMailer(new Map(), true);
    const error = yield* Effect.flip(mailer.send(reminder("Finish setting up your Pourover account")));

    expect(error).toStrictEqual(MailUnavailable.make({}));
  }).pipe(Effect.scoped),
);
