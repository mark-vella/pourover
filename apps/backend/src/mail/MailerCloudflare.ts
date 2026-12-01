import * as Alchemy from "alchemy";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as Cloudflare from "@alchemy.run/cloudflare";

import {
  type MailMessage,
  MailRejected,
  type MailSent,
  MailUnavailable,
  Mailer,
  type MailerService,
  mailFrom,
} from "@pourover/mail";

// https://developers.cloudflare.com/email-service/api/send-emails/workers-api/ lists the binding's error codes.
const RejectedCode = Schema.Literals([
  "E_VALIDATION_ERROR",
  "E_FIELD_MISSING",
  "E_TOO_MANY_RECIPIENTS",
  "E_TOO_MANY_ATTACHMENTS",
  "E_SENDER_NOT_VERIFIED",
  "E_RECIPIENT_NOT_ALLOWED",
  "E_RECIPIENT_SUPPRESSED",
  "E_SENDER_DOMAIN_NOT_AVAILABLE",
  "E_CONTENT_TOO_LARGE",
  "E_HEADER_NOT_ALLOWED",
  "E_HEADER_USE_API_FIELD",
  "E_HEADER_VALUE_INVALID",
  "E_HEADER_VALUE_TOO_LONG",
  "E_HEADER_NAME_INVALID",
  "E_HEADERS_TOO_LARGE",
  "E_HEADERS_TOO_MANY",
]);

const isRejectedCode = Schema.is(RejectedCode);

const decodeFailureCode = Schema.decodeUnknownOption(
  Schema.Struct({ code: Schema.String.check(Schema.isPattern(/^E_[A-Z_]{1,64}$/)) }),
);

const classify = (error: Cloudflare.Email.SendEmailError) =>
  Option.match(decodeFailureCode(error.cause), {
    onNone: () => MailUnavailable.make({}),
    onSome: ({ code }) => (isRejectedCode(code) ? MailRejected.make({ code }) : MailUnavailable.make({ code })),
  });

/**
 * How long one send waits for the mail binding. Inside the browser's 20-second call deadline, which a magic-link
 * request waits under, and inside ReminderMail's 8-second attempt, which also looks up the address first.
 */
const mailSendDeadline = Duration.seconds(5);

const timedOut = Effect.logWarning("Mail send timed out").pipe(Effect.andThen(Effect.fail(MailUnavailable.make({}))));

const make = Effect.gen(function* () {
  const from = yield* mailFrom;
  const binding = yield* Cloudflare.Email.SendEmail("Mail", { allowedSenderAddresses: [from] });
  const client = yield* Cloudflare.Email.Send(binding);
  const runtime = yield* Alchemy.RuntimeContext;

  const send = Effect.fn("Mailer.send")(function* (message: MailMessage) {
    const { messageId } = yield* client
      .send({ from, to: message.to, subject: message.subject, text: message.text, html: message.html })
      .pipe(
        // oxlint-disable-next-line anti-slop/no-reprovide-ambient-service -- Mailer.send is typed without requirements (packages/mail/src/Mailer.ts:37) and runs in later policy deliveries, outside the layers around init, so the RuntimeContext read once at Worker init is provided per call (init-capture, AGENTS.md "Effect endpoint composition").
        Effect.provideService(Alchemy.RuntimeContext, runtime),
        Effect.mapError(classify),
        Effect.timeoutOrElse({ duration: mailSendDeadline, orElse: () => timedOut }),
      );

    return { messageId } satisfies MailSent;
  });

  return { send } satisfies MailerService;
});

export const MailerCloudflare = Layer.effect(Mailer, make);
