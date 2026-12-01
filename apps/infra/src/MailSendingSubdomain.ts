import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";

import { type EmailAddress, mailFrom } from "@pourover/mail";

const mailZoneId = Config.option(Config.String("MAIL_ZONE_ID"));

const domainOf = (address: EmailAddress) =>
  Option.match(String.lastIndexOf("@")(address), {
    onNone: () => address,
    onSome: (at) => String.slice(at + 1)(address),
  });

export const MailSendingSubdomain = Effect.gen(function* () {
  const stage = yield* Alchemy.Stage;

  if (stage !== "prod") {
    return Option.none();
  }

  const zone = yield* mailZoneId;

  return yield* Option.match(zone, {
    onNone: () => Effect.succeedNone,
    onSome: Effect.fnUntraced(function* (zoneId) {
      const from = yield* mailFrom;

      return yield* Cloudflare.Email.SendingSubdomain("MailSending", {
        zoneId,
        name: domainOf(from),
        previewEnabled: false,
      });
    }, Effect.asSome),
  });
});
