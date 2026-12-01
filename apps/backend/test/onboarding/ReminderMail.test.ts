import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect, it } from "@effect/vitest";

import { AccountWriteRefused, AccountWriteRpcs, ContactLookupFailed, ContactNotFound } from "@pourover/auth/AuthRpcs";
import {
  EmailAddress,
  type MailMessage,
  MailRejected,
  MailUnavailable,
  Mailer,
  type MailerService,
} from "@pourover/mail";
import type { ReminderStage } from "@pourover/onboarding/Client/RemindClient.command";
import {
  DeliveryKey,
  ReminderMailUnavailable,
  ReminderUndeliverable,
} from "@pourover/onboarding/Client/ReminderMail.external";
import { UserId } from "@pourover/onboarding/UserId";

import type { AuthWorkerRpc } from "../../src/auth/ActorLookup.ts";
import { reminderLinks } from "../../src/onboarding/ReminderEmails.ts";
import { makeReminderMail } from "../../src/onboarding/ReminderMail.ts";
import { makeCloudflareNativeRpcHandler } from "../../src/rpc/CloudflareNativeRpcHandler.ts";
import { withLogLines } from "../support/withLogLines.ts";

const accountWriteKey = Redacted.make("5d0c9e1f7a3b48e2b6c1d9f04a7e3b2c8f6d1a0e9b4c7f2a5e8d3b6c9f0a1e4d");

const samEmail = "sam@example.com";

const links = Effect.succeedSome(reminderLinks(new URL("https://app.pourover.test")));

const reminder = (stage: ReminderStage) => ({
  userId: UserId.make("u-sam"),
  stage,
  deliveryKey: DeliveryKey.make("ClientOnboarding/u-sam:2"),
});

type ContactAnswer = Effect.Effect<string, ContactNotFound | ContactLookupFailed | AccountWriteRefused>;

const authWorker = Effect.fnUntraced(function* (answer: ContactAnswer) {
  const lookups: globalThis.Array<{ readonly userId: string; readonly accountWriteKey: string }> = [];

  const handlers = yield* AccountWriteRpcs.toHandlers({
    MarkOnboarded: () => Effect.die("reminder mail never writes the account"),
    GetContact: ({ userId, accountWriteKey: presentedKey }) =>
      Effect.sync(() => lookups.push({ userId, accountWriteKey: Redacted.value(presentedKey) })).pipe(
        Effect.andThen(answer),
        Effect.map((email) => ({ email: Redacted.make(EmailAddress.make(email)) })),
      ),
    DeleteAuthUser: () => Effect.die("reminder mail never deletes an account"),
    DescribeAuthUser: () => Effect.die("reminder mail never describes a user"),
  });

  const call = yield* makeCloudflareNativeRpcHandler(AccountWriteRpcs).pipe(Effect.provideContext(handlers));

  const auth: AuthWorkerRpc = {
    call: (request) => call(structuredClone(request)).pipe(Effect.map((batch) => structuredClone(batch))),
  };

  return { auth, lookups };
});

const recordingMailer = (sent: globalThis.Array<MailMessage>): MailerService => ({
  send: (message) => Effect.sync(() => ({ messageId: `<m${sent.push(message)}@mail.pourover.test>` })),
});

const failingMailer = (error: MailRejected | MailUnavailable): MailerService => ({ send: () => Effect.fail(error) });

const reminderMailWith = (
  auth: AuthWorkerRpc,
  mailer: MailerService,
  options: { readonly key?: boolean; readonly links?: boolean } = {},
) =>
  makeReminderMail(
    Effect.succeed(auth),
    options.key === false ? Effect.succeedNone : Effect.succeedSome(accountWriteKey),
    options.links === false ? Effect.succeedNone : links,
  ).pipe(Effect.provideService(Mailer, mailer));

it.effect("mails the 12-hour copy to the address GetContact returns, presenting the account write key", () =>
  Effect.gen(function* () {
    const { auth, lookups } = yield* authWorker(Effect.succeed(samEmail));
    const sent: globalThis.Array<MailMessage> = [];
    const reminderMail = yield* reminderMailWith(auth, recordingMailer(sent));

    yield* reminderMail.send(reminder("12h"));

    expect({ lookups, sent }).toStrictEqual({
      lookups: [{ userId: "u-sam", accountWriteKey: Redacted.value(accountWriteKey) }],
      sent: [
        {
          to: samEmail,
          subject: "Finish setting up your Pourover account",
          text:
            "You started setting up your Pourover account but haven't finished yet. It only takes a few minutes. " +
            "Pick up where you left off:\n\n" +
            "https://app.pourover.test/onboarding\n\n" +
            "You're getting this because you started signing up for Pourover. Don't want reminders? " +
            "https://app.pourover.test/onboarding?stop-reminders\n",
          html:
            "<p>You started setting up your Pourover account but haven&#39;t finished yet. It only takes a few minutes. " +
            "Pick up where you left off:</p>" +
            '<p><a href="https://app.pourover.test/onboarding">https://app.pourover.test/onboarding</a></p>' +
            "<p>You&#39;re getting this because you started signing up for Pourover. Don&#39;t want reminders? " +
            '<a href="https://app.pourover.test/onboarding?stop-reminders">' +
            "https://app.pourover.test/onboarding?stop-reminders</a></p>",
        },
      ],
    });
  }),
);

it.effect("renders each stage's own subject, and the last reminder says it is the last", () =>
  Effect.gen(function* () {
    const { auth } = yield* authWorker(Effect.succeed(samEmail));
    const sent: globalThis.Array<MailMessage> = [];
    const reminderMail = yield* reminderMailWith(auth, recordingMailer(sent));

    yield* reminderMail.send(reminder("1w"));
    yield* reminderMail.send(reminder("1m"));

    expect(Array.map(sent, ({ subject, text }) => ({ subject, text }))).toStrictEqual([
      {
        subject: "Your Pourover account is almost ready",
        text:
          "Your Pourover account is still waiting for a few details. Finish setting it up here:\n\n" +
          "https://app.pourover.test/onboarding\n\n" +
          "You're getting this because you started signing up for Pourover. Don't want reminders? " +
          "https://app.pourover.test/onboarding?stop-reminders\n",
      },
      {
        subject: "Last reminder: finish your Pourover account",
        text:
          "This is our last reminder. If you still want your Pourover account, finish setting it up here:\n\n" +
          "https://app.pourover.test/onboarding\n\n" +
          "After this we'll stop reminding you, though you can come back at any time.\n\n" +
          "You're getting this because you started signing up for Pourover. Don't want reminders? " +
          "https://app.pourover.test/onboarding?stop-reminders\n",
      },
    ]);
  }),
);

it.effect("logs the delivery key and the provider's messageId, never the address", () =>
  Effect.gen(function* () {
    const { auth } = yield* authWorker(Effect.succeed(samEmail));
    const reminderMail = yield* reminderMailWith(auth, recordingMailer([]));

    const { lines } = yield* withLogLines(reminderMail.send(reminder("12h")));

    expect(lines).toStrictEqual([
      'level=INFO message="Reminder sent" deliveryKey=ClientOnboarding/u-sam:2 stage=12h messageId=<m1@mail.pourover.test>',
    ]);
    expect(Array.join(lines, "\n")).not.toContain(samEmail);
  }),
);

it.effect("reports a user without a contact as undeliverable, so the policy acknowledges it", () =>
  Effect.gen(function* () {
    const { auth } = yield* authWorker(ContactNotFound.make({}).pipe(Effect.fail));
    const sent: globalThis.Array<MailMessage> = [];
    const reminderMail = yield* reminderMailWith(auth, recordingMailer(sent));

    const { result: error, lines } = yield* withLogLines(reminderMail.send(reminder("12h")).pipe(Effect.flip));

    expect({ error, sent, lines }).toStrictEqual({
      error: ReminderUndeliverable.make({ reason: "no-contact" }),
      sent: [],
      lines: [
        'level=WARN message="Reminder not sent" deliveryKey=ClientOnboarding/u-sam:2 stage=12h error=ContactNotFound outcome=ReminderUndeliverable',
      ],
    });
  }),
);

it.effect("reports a message the provider rejects as undeliverable, logging only the provider's code", () =>
  Effect.gen(function* () {
    const { auth } = yield* authWorker(Effect.succeed(samEmail));

    const reminderMail = yield* reminderMailWith(
      auth,
      failingMailer(MailRejected.make({ code: "E_RECIPIENT_SUPPRESSED" })),
    );

    const { result: error, lines } = yield* withLogLines(reminderMail.send(reminder("1w")).pipe(Effect.flip));

    expect({ error, lines }).toStrictEqual({
      error: ReminderUndeliverable.make({ reason: "rejected" }),
      lines: [
        'level=WARN message="Reminder not sent" deliveryKey=ClientOnboarding/u-sam:2 stage=1w error=MailRejected code=E_RECIPIENT_SUPPRESSED outcome=ReminderUndeliverable',
      ],
    });
    expect(Array.join(lines, "\n")).not.toContain(samEmail);
  }),
);

it.effect("reports every failure that may pass on a later try as unavailable, so the policy redelivers it", () =>
  Effect.gen(function* () {
    const working = yield* authWorker(Effect.succeed(samEmail));
    const refusing = yield* authWorker(AccountWriteRefused.make({}).pipe(Effect.fail));
    const failing = yield* authWorker(ContactLookupFailed.make({}).pipe(Effect.fail));
    const unconfigured = yield* authWorker(Effect.succeed(samEmail));

    const unreachable: AuthWorkerRpc = {
      call: () => Effect.fail(new Cloudflare.Workers.RpcCallError({ method: "call", cause: "binding missing" })),
    };

    const attempts = [
      reminderMailWith(working.auth, failingMailer(MailUnavailable.make({ code: "E_RATE_LIMIT_EXCEEDED" }))),
      reminderMailWith(refusing.auth, recordingMailer([])),
      reminderMailWith(failing.auth, recordingMailer([])),
      reminderMailWith(unreachable, recordingMailer([])),
      reminderMailWith(unconfigured.auth, recordingMailer([]), { key: false }),
      reminderMailWith(unconfigured.auth, recordingMailer([]), { links: false }),
    ];

    const { result: errors, lines } = yield* withLogLines(
      Effect.forEach(attempts, (make) => Effect.flatMap(make, (mail) => Effect.flip(mail.send(reminder("12h")))), {
        concurrency: 1,
      }),
    );

    const failed = (error: string, code?: string) =>
      `level=WARN message="Reminder not sent" deliveryKey=ClientOnboarding/u-sam:2 stage=12h error=${error}` +
      `${code === undefined ? "" : ` code=${code}`} outcome=ReminderMailUnavailable`;

    expect({ errors, lines, unconfiguredLookups: unconfigured.lookups }).toStrictEqual({
      errors: Array.replicate(ReminderMailUnavailable.make({}), 6),
      lines: [
        failed("MailUnavailable", "E_RATE_LIMIT_EXCEEDED"),
        failed("AccountWriteRefused"),
        failed("ContactLookupFailed"),
        failed("RpcClientError"),
        failed("ReminderMailUnconfigured", "account-write-key"),
        failed("ReminderMailUnconfigured", "app-url"),
      ],
      unconfiguredLookups: [],
    });
  }),
);

it.effect("gives up on an attempt that has not finished after 8 seconds, as unavailable", () =>
  Effect.gen(function* () {
    const silent: AuthWorkerRpc = { call: () => Effect.never };
    const reminderMail = yield* reminderMailWith(silent, recordingMailer([]));

    const attempt = yield* Effect.flip(reminderMail.send(reminder("12h"))).pipe(Effect.forkChild);

    yield* TestClock.adjust("7999 millis");
    const pendingAt7999ms = yield* Effect.sync(() => attempt.pollUnsafe() === undefined);
    yield* TestClock.adjust("1 milli");
    const error = yield* Fiber.join(attempt);

    expect({ pendingAt7999ms, error }).toStrictEqual({
      pendingAt7999ms: true,
      error: ReminderMailUnavailable.make({}),
    });
  }),
);
