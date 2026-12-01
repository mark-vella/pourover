import * as Layer from "effect/Layer";

import * as Domain from "@alchemy.run/domain";

import type { AccountCaseTimings } from "./Client/AccountCase.ts";
import { AccountCaseAlerts, accountCaseAlertsLive } from "./Client/AccountCaseAlerts.policy.ts";
import { AccountCaseRetention, accountCaseRetentionLive } from "./Client/AccountCaseRetention.policy.ts";
import type { AccountResolution } from "./Client/AccountResolutionAuthority.context.ts";
import { AccountWrite, accountWriteLive } from "./Client/AccountWrite.policy.ts";
import { CaseErasure, caseErasureLive } from "./Client/CaseErasure.policy.ts";
import { ClientOnboarding } from "./Client/ClientOnboarding.aggregate.ts";
import { ClientProgress, ClientProgressLive } from "./Client/ClientProgress.view.ts";
import { ReminderDelivery, ReminderDeliveryLive } from "./Client/ReminderDelivery.policy.ts";
import { Reminders, RemindersLive } from "./Client/Reminders.policy.ts";

export class Onboarding extends Domain.Model(
  "Onboarding",
  {
    aggregates: [ClientOnboarding],
    views: [ClientProgress],
    policies: [AccountWrite, Reminders, ReminderDelivery, AccountCaseRetention, AccountCaseAlerts, CaseErasure],
  },
  {
    description:
      "Client onboarding: a client's profile, terms and submit, the account write it leads to, reminders and churn, and the retention and erasure of what it stores.",
  },
) {}

export const onboardingHandlers = (accountResolution: AccountResolution, timings: AccountCaseTimings) =>
  Layer.mergeAll(
    accountWriteLive(accountResolution, timings),
    RemindersLive,
    ReminderDeliveryLive,
    accountCaseRetentionLive(timings),
    accountCaseAlertsLive(timings),
    caseErasureLive(timings),
    ClientProgressLive,
  );
