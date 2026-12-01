import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { type MailLink, magicLinkEmail, passwordResetEmail, verificationEmail } from "@pourover/auth";
import type { AuthMail } from "@pourover/auth/AuthOptions";
import { EmailAddress, type MailContent, Mailer } from "@pourover/mail";

const decodeEmailAddress = Schema.decodeEffect(EmailAddress);

/**
 * A failed send rejects with the `MailRejected` or `MailUnavailable` value.
 * Better Auth logs and swallows that rejection on sign-up and sign-in, and fails the request for a magic link. A reset
 * mail is sent in the background, so its rejection is logged and the reset request still answers as one for an
 * unknown address does.
 */
export const sendingAuthMail = Effect.gen(function* () {
  const mailer = yield* Mailer;
  const context = yield* Effect.context();
  const run = Effect.runPromiseWith(context);

  const sendLink = (template: (link: MailLink) => MailContent) => (link: MailLink) =>
    run(
      Effect.gen(function* () {
        const to = yield* decodeEmailAddress(link.email).pipe(Effect.orDie);

        yield* mailer.send({ to, ...template(link) });
      }),
    );

  return {
    sendVerificationEmail: sendLink(verificationEmail),
    sendMagicLink: sendLink(magicLinkEmail),
    sendPasswordReset: sendLink(passwordResetEmail),
  } satisfies AuthMail;
});
