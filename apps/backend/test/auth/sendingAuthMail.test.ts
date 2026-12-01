import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { describe, expect, it } from "@effect/vitest";

import { type MailMessage, MailUnavailable, Mailer, type MailerService } from "@pourover/mail";

import { sendingAuthMail } from "../../src/auth/sendingAuthMail.ts";

const verifyUrl = "https://api.example.com/api/auth/verify-email?token=eyJhbGciOiJIUzI1NiJ9.e30.sig&callbackURL=%2F";

const magicLinkUrl = "https://api.example.com/api/auth/magic-link/verify?token=Zq4tW8&callbackURL=%2Fhome";

const resetUrl = "https://app.example.com/api/auth/reset-password/Rk8sWz4yHb6n?callbackURL=%2Freset-password";

const isMailUnavailable = Schema.is(MailUnavailable);

const authMail = (mailer: MailerService) => sendingAuthMail.pipe(Effect.provideService(Mailer, mailer));

const recordingMailer = (sent: globalThis.Array<MailMessage>): MailerService => ({
  send: (message) => Effect.sync(() => ({ messageId: `<m${sent.push(message)}@mail.pourover.test>` })),
});

describe("sendingAuthMail", () => {
  it.effect("mails the verification template, carrying the exact link, to the user", () =>
    Effect.gen(function* () {
      const sent: globalThis.Array<MailMessage> = [];
      const mail = yield* authMail(recordingMailer(sent));

      yield* Effect.promise(() => mail.sendVerificationEmail({ email: "ada@example.com", url: verifyUrl }));

      expect(Array.map(sent, ({ to, subject }) => ({ to, subject }))).toEqual([
        { to: "ada@example.com", subject: "Verify your Pourover email address" },
      ]);
      expect(sent[0]?.text).toContain(`\n${verifyUrl}\n`);
    }),
  );

  it.effect("mails the magic-link template, carrying the exact link, to the user", () =>
    Effect.gen(function* () {
      const sent: globalThis.Array<MailMessage> = [];
      const mail = yield* authMail(recordingMailer(sent));

      yield* Effect.promise(() => mail.sendMagicLink({ email: "ada@example.com", url: magicLinkUrl }));

      expect(Array.map(sent, ({ to, subject }) => ({ to, subject }))).toEqual([
        { to: "ada@example.com", subject: "Sign in to Pourover" },
      ]);
      expect(sent[0]?.text).toContain(`\n${magicLinkUrl}\n`);
    }),
  );

  it.effect("mails the password-reset template, carrying the exact link and its lifetime, to the user", () =>
    Effect.gen(function* () {
      const sent: globalThis.Array<MailMessage> = [];
      const mail = yield* authMail(recordingMailer(sent));

      yield* Effect.promise(() => mail.sendPasswordReset({ email: "ada@example.com", url: resetUrl }));

      expect(Array.map(sent, ({ to, subject }) => ({ to, subject }))).toEqual([
        { to: "ada@example.com", subject: "Reset your Pourover password" },
      ]);
      expect(sent[0]?.text).toContain("within 30 minutes");
      expect(sent[0]?.text).toContain(`\n${resetUrl}\n`);
    }),
  );

  it.effect("rejects with the MailUnavailable value when the mailer cannot send", () =>
    Effect.gen(function* () {
      const mail = yield* authMail({
        send: () => Effect.fail(MailUnavailable.make({ code: "E_RATE_LIMIT_EXCEEDED" })),
      });

      const rejection = yield* Effect.flip(
        Effect.tryPromise({
          try: () => mail.sendMagicLink({ email: "ada@example.com", url: magicLinkUrl }),
          catch: (error) => Option.liftPredicate(error, isMailUnavailable),
        }),
      );

      expect(rejection).toStrictEqual(Option.some(MailUnavailable.make({ code: "E_RATE_LIMIT_EXCEEDED" })));
    }),
  );
});
