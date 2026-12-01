import * as Config from "effect/Config";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { MailRejected, MailUnavailable } from "./MailErrors.ts";

export const EmailAddress = Schema.String.check(Schema.isPattern(/^[^\s@<>",]+@[^\s@<>",]+$/)).pipe(
  Schema.brand("EmailAddress"),
);

export type EmailAddress = typeof EmailAddress.Type;

export const MailContent = Schema.Struct({
  subject: Schema.NonEmptyString,
  text: Schema.NonEmptyString,
  html: Schema.NonEmptyString,
});

export type MailContent = typeof MailContent.Type;

export const MailMessage = Schema.Struct({
  to: EmailAddress,
  ...MailContent.fields,
});

export type MailMessage = typeof MailMessage.Type;

export const mailFrom = Config.schema(EmailAddress, "MAIL_FROM");

/** What the provider answered for an accepted message. */
export type MailSent = {
  readonly messageId: string;
};

export type MailerService = {
  readonly send: (message: MailMessage) => Effect.Effect<MailSent, MailRejected | MailUnavailable>;
};

export class Mailer extends Context.Service<Mailer, MailerService>()("@pourover/mail/Mailer") {}
