import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { AccountCaseAlert, type AccountCaseAlertStage } from "@pourover/onboarding/Client/AccountCaseAlert.external";

const messages = {
  review: "Account case review due",
  "final-notice": "Account case final notice",
  expired: "Account case expired",
} as const satisfies Record<AccountCaseAlertStage, string>;

export const AccountCaseAlertLive = AccountCaseAlert.toLayer(
  Effect.succeed({
    raise: ({ userId, stage, expiresAt }) =>
      Effect.logWarning(messages[stage]).pipe(
        Effect.annotateLogs({ userId, stage, expiresAt: DateTime.formatIso(expiresAt) }),
      ),
  }),
);
