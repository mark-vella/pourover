import * as Effect from "effect/Effect";

import * as Domain from "@alchemy.run/domain";

import { type AccountCaseTimings, caseClock } from "./AccountCase.ts";
import { AccountCaseAlert } from "./AccountCaseAlert.external.ts";
import { ClientOnboarding, isReviewable } from "./ClientOnboarding.aggregate.ts";
import { AccountCaseReviewDue } from "./ReviewAccountCase.command.ts";

export class AccountCaseAlerts extends Domain.Policy(
  "AccountCaseAlerts",
  {
    from: ClientOnboarding,
    on: [AccountCaseReviewDue],
  },
  { description: "Raises the review and final-notice alerts of an account case that is still open." },
) {}

export const accountCaseAlertsLive = (timings: AccountCaseTimings) =>
  AccountCaseAlerts.toLayer(
    Effect.gen(function* () {
      const alert = yield* AccountCaseAlert;
      const onboardings = yield* ClientOnboarding;

      return Effect.fn(function* ({ source, event }) {
        const current = yield* onboardings.get(source);

        if (isReviewable(current, event.openedSeq)) {
          yield* alert.raise({ userId: source.id, stage: event.stage, expiresAt: caseClock(event, timings).expiresAt });
        }
      });
    }),
  );
