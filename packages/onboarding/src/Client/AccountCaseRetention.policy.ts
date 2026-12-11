import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as Domain from "@alchemy.run/domain";

import * as AccountCase from "./AccountCase.ts";
import { ClientOnboarding } from "./ClientOnboarding.aggregate.ts";
import { caseOf } from "./ClientOnboardingState.ts";
import { ExpireAccountCase } from "./ExpireAccountCase.command.ts";
import { AccountResolutionRequired } from "./RequireAccountResolution.command.ts";
import { ReviewAccountCase } from "./ReviewAccountCase.command.ts";

/** Policy that arms review, final-notice, and expiry timers for the account case opened by an event. */
export class AccountCaseRetention extends Domain.Policy(
  "AccountCaseRetention",
  {
    from: ClientOnboarding,
    on: [AccountResolutionRequired],
  },
  {
    description:
      "Arms the review, final-notice and expiry timers of the case its event opened, while that case is held.",
  },
) {}

/** Creates the AccountCaseRetention layer using the given case timing thresholds. */
export const accountCaseRetentionLive = (timings: AccountCase.AccountCaseTimings) =>
  AccountCaseRetention.toLayer(
    Effect.gen(function* () {
      const onboardings = yield* ClientOnboarding;

      return Effect.fn(function* (delivery) {
        const { source, envelope } = delivery;
        const current = yield* onboardings.get(source);
        // Only the event that opened the case arms its timers. Another trigger arming a name fires it again even after
        // it ran, while a redelivery repeats its own trigger's arming, which the host leaves as it is
        // (@alchemy.run/domain src/DurableObjects.ts:1180-1192, as patched).
        const maybeOpenedCase = Option.filter(caseOf(current), (accountCase) => accountCase.openedSeq === envelope.seq);

        yield* Option.match(maybeOpenedCase, {
          // A ResolutionRequired stored before cases had an anchor never arms until a retry fails again and opens a
          // case, anchored at that failure; an Abandoned one never arms. No stage holds either while
          // ACCOUNT_RESOLUTION=record is unbound; confirm none is stored before a stage binds it.
          onNone: () => Effect.void,
          onSome: (accountCase) => {
            const { openedSeq } = accountCase;
            const clock = AccountCase.caseClock(accountCase, timings);
            const ids = AccountCase.caseTimerIds(openedSeq);

            return Effect.all(
              [
                onboardings.schedule(ReviewAccountCase.make({ userId: source.id, stage: "review", openedSeq }), {
                  at: clock.reviewAt,
                  commandId: ids.review,
                }),
                onboardings.schedule(ReviewAccountCase.make({ userId: source.id, stage: "final-notice", openedSeq }), {
                  at: clock.finalNoticeAt,
                  commandId: ids.finalNotice,
                }),
                onboardings.schedule(ExpireAccountCase.make({ userId: source.id, openedSeq }), {
                  at: clock.expiresAt,
                  commandId: ids.expiry,
                }),
              ],
              { concurrency: 1, discard: true },
            );
          },
        });
      });
    }),
  );
