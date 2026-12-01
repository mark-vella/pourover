import * as Alchemy from "alchemy";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect, it } from "@effect/vitest";

import { EmailAddress, MailRejected, MailUnavailable, Mailer } from "@pourover/mail";

import { MailerCloudflare } from "../../src/mail/MailerCloudflare.ts";
import { withLogLines } from "../support/withLogLines.ts";

type Delivery = {
  readonly allowedSenders: ReadonlyArray<string> | undefined;
  readonly message: Cloudflare.Email.SendEmailMessage;
};

type Outcome = (delivery: Delivery) => Effect.Effect<void, Cloudflare.Email.SendEmailError>;

const runtime: Alchemy.BaseRuntimeContext = {
  Type: "Cloudflare.Worker",
  id: "Auth",
  env: {},
  get: () => Effect.undefined,
  set: (id) => Effect.succeed(id),
};

const fakeSend = (outcome: Outcome) =>
  Layer.succeed(Cloudflare.Email.Send, (binding: Cloudflare.Email.SendEmail) =>
    Effect.succeed({
      raw: Effect.die("the raw binding is not used"),
      send: (message: Cloudflare.Email.SendEmailMessage) =>
        outcome({ allowedSenders: binding.allowedSenderAddresses, message }).pipe(
          Effect.as({ messageId: "<m1@mail.pourover.test>" }),
        ),
      sendRaw: () => Effect.die("raw sends are not used"),
    }),
  );

const send = Effect.fnUntraced(function* (outcome: Outcome) {
  const services = yield* Layer.build(
    MailerCloudflare.pipe(
      Layer.provide(
        Layer.mergeAll(
          fakeSend(outcome),
          Layer.succeed(Alchemy.RuntimeContext, runtime),
          ConfigProvider.layer(ConfigProvider.fromUnknown({ MAIL_FROM: "noreply@mail.pourover.test" })),
        ),
      ),
    ),
  );

  return yield* Context.get(services, Mailer).send({
    to: EmailAddress.make("ada@example.com"),
    subject: "Sign in to Pourover",
    text: "Open this link to sign in.",
    html: "<p>Open this link to sign in.</p>",
  });
}, Effect.scoped);

const failWith = (cause: Error) => () =>
  Effect.fail(new Cloudflare.Email.SendEmailError({ message: cause.message, cause }));

const providerError = (code: string) => Object.assign(new Error(`send failed for ada@example.com: ${code}`), { code });

describe("MailerCloudflare", () => {
  it.effect("sends from MAIL_FROM, which is the only sender the binding allows, and returns the messageId", () =>
    Effect.gen(function* () {
      const deliveries: globalThis.Array<Delivery> = [];

      const sent = yield* send((delivery) => Effect.sync(() => void deliveries.push(delivery)));

      expect(sent).toStrictEqual({ messageId: "<m1@mail.pourover.test>" });
      expect(deliveries).toEqual([
        {
          allowedSenders: ["noreply@mail.pourover.test"],
          message: {
            from: "noreply@mail.pourover.test",
            to: "ada@example.com",
            subject: "Sign in to Pourover",
            text: "Open this link to sign in.",
            html: "<p>Open this link to sign in.</p>",
          },
        },
      ]);
    }),
  );

  it.effect("reports a suppressed recipient as a permanent rejection carrying only its code", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(send(failWith(providerError("E_RECIPIENT_SUPPRESSED"))));

      expect(error).toStrictEqual(MailRejected.make({ code: "E_RECIPIENT_SUPPRESSED" }));
    }),
  );

  it.effect("reports a rate limit as a transient failure carrying only its code", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(send(failWith(providerError("E_RATE_LIMIT_EXCEEDED"))));

      expect(error).toStrictEqual(MailUnavailable.make({ code: "E_RATE_LIMIT_EXCEEDED" }));
    }),
  );

  it.effect("reports a failure without a provider code as transient and drops its message", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(send(failWith(new Error("email from evil@example.com not allowed"))));

      expect(error).toStrictEqual(MailUnavailable.make({}));
    }),
  );

  it.effect("gives up on a mail binding that has not answered after 5 seconds, as a transient failure", () =>
    Effect.gen(function* () {
      const attempt = yield* send(() => Effect.never).pipe(Effect.flip, withLogLines, Effect.forkChild);

      yield* TestClock.adjust("4999 millis");
      const pendingAt4999ms = yield* Effect.sync(() => attempt.pollUnsafe() === undefined);
      yield* TestClock.adjust("1 milli");
      const { result: error, lines } = yield* Fiber.join(attempt);

      expect({ pendingAt4999ms, error, lines }).toStrictEqual({
        pendingAt4999ms: true,
        error: MailUnavailable.make({}),
        lines: ['level=WARN message="Mail send timed out"'],
      });
    }),
  );
});
