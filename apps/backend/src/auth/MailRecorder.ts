import type * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as Cloudflare from "@alchemy.run/cloudflare";

import type { MailLink } from "@pourover/auth";
import type { AuthMail } from "@pourover/auth/AuthOptions";
import { EmailAddress, MailUnavailable } from "@pourover/mail";

export const MailRecords = Cloudflare.KV.Namespace("MailRecords");

export const RecordedLink = Schema.fromJsonString(
  Schema.Struct({
    kind: Schema.Literals(["verification", "magic-link", "password-reset"]),
    to: EmailAddress,
    url: Schema.NonEmptyString,
  }),
);

export type RecordedLink = typeof RecordedLink.Type;

const decodeEmailAddress = Schema.decodeEffect(EmailAddress);

const encodeRecord = Schema.encodeEffect(RecordedLink);

export const recordingAuthMail = Effect.gen(function* () {
  const records = yield* Cloudflare.KV.WriteNamespace(MailRecords);
  const context = yield* Effect.context<Alchemy.RuntimeContext>();
  const run = Effect.runPromiseWith(context);

  const recordLink = Effect.fn("AuthMail.recordLink")(function* (kind: RecordedLink["kind"], link: MailLink) {
    const to = yield* decodeEmailAddress(link.email).pipe(Effect.orDie);
    const record = yield* encodeRecord({ kind, to, url: link.url }).pipe(Effect.orDie);

    yield* records.put(to, record).pipe(Effect.mapError(() => MailUnavailable.make({})));
  });

  return {
    sendVerificationEmail: (link) => run(recordLink("verification", link)),
    sendMagicLink: (link) => run(recordLink("magic-link", link)),
    sendPasswordReset: (link) => run(recordLink("password-reset", link)),
  } satisfies AuthMail;
});
