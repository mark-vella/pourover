import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as Cloudflare from "@alchemy.run/cloudflare";

import { AccountWriteRpcs } from "@pourover/auth/AuthRpcs";
import { Mailer } from "@pourover/mail";
import type { ReminderStage } from "@pourover/onboarding/Client/RemindClient.command";
import {
  type DeliveryKey,
  ReminderMail,
  ReminderMailUnavailable,
  ReminderUndeliverable,
} from "@pourover/onboarding/Client/ReminderMail.external";
import type { UserId } from "@pourover/onboarding/UserId";

import { readAccountWriteKey } from "../auth/AccountWriteKey.ts";
import { type AuthWorkerRpc, authWorkerUnreachable } from "../auth/ActorLookup.ts";
import { AuthWorker } from "../auth/binding.ts";
// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- This factory builds a transport client, not an Effect service implementation.
import { makeCloudflareNativeRpcClient } from "../rpc/CloudflareNativeRpcClient.ts";
import { type ReminderLinks, reminderEmails, reminderLinks } from "./ReminderEmails.ts";

class ReminderMailUnconfigured extends Schema.TaggedError<
  ReminderMailUnconfigured,
  { readonly brand: unique symbol }
>()("ReminderMailUnconfigured", { missing: Schema.Literals(["account-write-key", "app-url"]) }) {}

// At plan, Alchemy binds every Config the init reads from the deploying shell (alchemy src/Platform.ts:573-578).
const readReminderLinks = Effect.gen(function* () {
  const alchemyPhase = yield* Alchemy.ALCHEMY_PHASE;

  if (alchemyPhase === "plan") {
    return Option.none<ReminderLinks>();
  }

  const appUrl = yield* Config.option(Config.URL("PUBLIC_APP_URL")).pipe(
    Effect.catchTag("ConfigError", () =>
      Effect.logWarning("Public app URL invalid").pipe(Effect.as(Option.none<URL>())),
    ),
  );

  return Option.map(appUrl, reminderLinks);
});

type SendArgs = { readonly userId: UserId; readonly stage: ReminderStage; readonly deliveryKey: DeliveryKey };

export const makeReminderMail = Effect.fnUntraced(function* <R, EKey, RKey, ELinks, RLinks>(
  bindAuthWorker: Effect.Effect<AuthWorkerRpc, never, R>,
  accountWriteKeyConfig: Effect.Effect<Option.Option<Redacted.Redacted>, EKey, RKey>,
  linksConfig: Effect.Effect<Option.Option<ReminderLinks>, ELinks, RLinks>,
) {
  const auth = yield* bindAuthWorker;
  const accountWriteKey = yield* accountWriteKeyConfig;
  const links = yield* linksConfig;
  const mailer = yield* Mailer;

  const send = Effect.fn("ReminderMail.send")(
    function* ({ userId, stage, deliveryKey }: SendArgs) {
      if (Option.isNone(accountWriteKey)) {
        return yield* ReminderMailUnconfigured.make({ missing: "account-write-key" });
      }

      if (Option.isNone(links)) {
        return yield* ReminderMailUnconfigured.make({ missing: "app-url" });
      }

      const client = yield* makeCloudflareNativeRpcClient(AccountWriteRpcs, (request) =>
        auth.call(request).pipe(Effect.mapError(() => authWorkerUnreachable)),
      );

      const { email } = yield* client.GetContact({ userId, accountWriteKey: accountWriteKey.value });
      const content = reminderEmails[stage](links.value);
      const { messageId } = yield* mailer.send({ to: Redacted.value(email), ...content });

      return yield* Effect.logInfo("Reminder sent").pipe(Effect.annotateLogs({ deliveryKey, stage, messageId }));
    },
    Effect.scoped,
    // Kept at 8 seconds (past MailerCloudflare's 5-second send bound and under ReminderDelivery's 9-second delivery
    // bound) so each mail attempt stays bounded; beta.88 has no 10-second backstop and redelivers a failed attempt
    // 2 seconds after it ends.
    Effect.timeout("8 seconds"),
    (effect, { stage, deliveryKey }) =>
      Effect.catch(effect, (error) => {
        const unavailable = { outcome: ReminderMailUnavailable.make({}), code: Option.none<string>() };

        const { outcome, code } = Match.valueTags(error, {
          ContactNotFound: () => ({
            outcome: ReminderUndeliverable.make({ reason: "no-contact" }),
            code: Option.none(),
          }),
          MailRejected: (rejected) => ({
            outcome: ReminderUndeliverable.make({ reason: "rejected" }),
            code: Option.some(rejected.code),
          }),
          MailUnavailable: (failed) => ({ ...unavailable, code: Option.fromUndefinedOr(failed.code) }),
          ReminderMailUnconfigured: (unconfigured) => ({ ...unavailable, code: Option.some(unconfigured.missing) }),
          ContactLookupFailed: () => unavailable,
          AccountWriteRefused: () => unavailable,
          RpcClientError: () => unavailable,
          TimeoutError: () => unavailable,
        });

        const warning = Effect.logWarning("Reminder not sent").pipe(
          Effect.annotateLogs({ outcome: outcome._tag }),
          Effect.annotateLogs(Option.match(code, { onNone: () => ({}), onSome: (value) => ({ code: value }) })),
          Effect.annotateLogs({ deliveryKey, stage, error: error._tag }),
        );

        return Effect.andThen(warning, Effect.fail(outcome));
      }),
  );

  return { send };
});

export const ReminderMailLive = ReminderMail.toLayer(
  makeReminderMail(Cloudflare.Workers.bindWorker(AuthWorker), readAccountWriteKey, readReminderLinks),
);
