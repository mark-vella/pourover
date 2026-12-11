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
import * as ReminderMailExternal from "@pourover/onboarding/Client/ReminderMail.external";
import type { UserId } from "@pourover/onboarding/UserId";

import { readAccountWriteKey } from "../auth/AccountWriteKey.ts";
import { type AuthWorkerRpc, authWorkerUnreachable } from "../auth/ActorLookup.ts";
import { AuthWorker } from "../auth/binding.ts";
// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- This factory builds a transport client, not an Effect service implementation.
import { makeCloudflareNativeRpcClient } from "../rpc/CloudflareNativeRpcClient.ts";
import * as ReminderEmails from "./ReminderEmails.ts";

class ReminderMailUnconfigured extends Schema.TaggedError<
  ReminderMailUnconfigured,
  { readonly brand: unique symbol }
>()("ReminderMailUnconfigured", { missing: Schema.Literals(["account-write-key", "app-url"]) }) {}

// At plan, Alchemy binds every Config the init reads from the deploying shell (alchemy src/Platform.ts:573-578).
const readReminderLinks = Effect.gen(function* () {
  const alchemyPhase = yield* Alchemy.ALCHEMY_PHASE;

  if (alchemyPhase === "plan") {
    return Option.none<ReminderEmails.ReminderLinks>();
  }

  return yield* Config.option(Config.URL("PUBLIC_APP_URL")).pipe(
    Effect.catchTag("ConfigError", () =>
      Effect.logWarning("Public app URL invalid").pipe(Effect.as(Option.none<URL>())),
    ),
    Effect.map(Option.map(ReminderEmails.reminderLinks)),
  );
});

type SendArgs = {
  readonly userId: UserId;
  readonly stage: ReminderStage;
  readonly deliveryKey: ReminderMailExternal.DeliveryKey;
};

/** Builds the `ReminderMail` External System handler from bound auth RPC, write key, and public app links. */
export const makeReminderMail = Effect.fnUntraced(function* <R, EKey, RKey, ELinks, RLinks>(
  bindAuthWorker: Effect.Effect<AuthWorkerRpc, never, R>,
  accountWriteKeyConfig: Effect.Effect<Option.Option<Redacted.Redacted>, EKey, RKey>,
  linksConfig: Effect.Effect<Option.Option<ReminderEmails.ReminderLinks>, ELinks, RLinks>,
) {
  const auth = yield* bindAuthWorker;
  const maybeAccountWriteKey = yield* accountWriteKeyConfig;
  const maybeLinks = yield* linksConfig;
  const mailer = yield* Mailer;

  const send = Effect.fn("ReminderMail.send")(
    function* (args: SendArgs) {
      const { userId, stage, deliveryKey } = args;

      if (Option.isNone(maybeAccountWriteKey)) {
        return yield* ReminderMailUnconfigured.make({ missing: "account-write-key" });
      }

      if (Option.isNone(maybeLinks)) {
        return yield* ReminderMailUnconfigured.make({ missing: "app-url" });
      }

      const client = yield* makeCloudflareNativeRpcClient(AccountWriteRpcs, (request) =>
        auth.call(request).pipe(Effect.mapError(() => authWorkerUnreachable)),
      );

      const { email } = yield* client.GetContact({ userId, accountWriteKey: maybeAccountWriteKey.value });
      const content = ReminderEmails.reminderEmails[stage](maybeLinks.value);
      const { messageId } = yield* mailer.send({ to: Redacted.value(email), ...content });

      return yield* Effect.logInfo("Reminder sent").pipe(Effect.annotateLogs({ deliveryKey, stage, messageId }));
    },
    Effect.scoped,
    // Kept at 8 seconds (past MailerCloudflare's 5-second send bound and under ReminderDelivery's 9-second delivery
    // bound) so each mail attempt stays bounded; beta.88 has no 10-second backstop and redelivers a failed attempt
    // 2 seconds after it ends.
    Effect.timeout("8 seconds"),
    (effect, args) =>
      effect.pipe(
        Effect.catch((error) => {
          const unavailable = {
            outcome: ReminderMailExternal.ReminderMailUnavailable.make({}),
            maybeCode: Option.none<string>(),
          };

          const { outcome, maybeCode } = Match.valueTags(error, {
            ContactNotFound: () => ({
              outcome: ReminderMailExternal.ReminderUndeliverable.make({ reason: "no-contact" }),
              maybeCode: Option.none(),
            }),
            MailRejected: (rejected) => ({
              outcome: ReminderMailExternal.ReminderUndeliverable.make({ reason: "rejected" }),
              maybeCode: Option.some(rejected.code),
            }),
            MailUnavailable: (failed) => ({ ...unavailable, maybeCode: Option.fromUndefinedOr(failed.code) }),
            ReminderMailUnconfigured: (unconfigured) => ({
              ...unavailable,
              maybeCode: Option.some(unconfigured.missing),
            }),
            ContactLookupFailed: () => unavailable,
            AccountWriteRefused: () => unavailable,
            RpcClientError: () => unavailable,
            TimeoutError: () => unavailable,
          });

          return Effect.logWarning("Reminder not sent").pipe(
            Effect.annotateLogs({ outcome: outcome._tag }),
            Effect.annotateLogs(Option.match(maybeCode, { onNone: () => ({}), onSome: (code) => ({ code }) })),
            Effect.annotateLogs({ deliveryKey: args.deliveryKey, stage: args.stage, error: error._tag }),
            Effect.andThen(Effect.fail(outcome)),
          );
        }),
      ),
  );

  return { send };
});

/** Layer that provides `ReminderMail` wired to the bound Auth Worker and runtime config. */
export const ReminderMailLive = ReminderMailExternal.ReminderMail.toLayer(
  makeReminderMail(Cloudflare.Workers.bindWorker(AuthWorker), readAccountWriteKey, readReminderLinks),
);
