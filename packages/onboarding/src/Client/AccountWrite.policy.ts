import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

import * as Domain from "@alchemy.run/domain";

import { AccountStatus } from "../AccountStatus.external.ts";
import type { AccountCaseTimings } from "./AccountCase.ts";
import { type AccountResolution, AccountResolutionAuthority } from "./AccountResolutionAuthority.context.ts";
import { firstAttempt } from "./AccountWriteOutcome.ts";
import { ClientOnboarding } from "./ClientOnboarding.aggregate.ts";
import { isPastExpiry, isPendingAttempt } from "./ClientOnboardingState.ts";
import { CompleteOnboarding } from "./CompleteOnboarding.command.ts";
import { DeliveryDeadline } from "./DeliveryDeadline.ts";
import { AccountWriteRechecked, RecheckAccountWrite } from "./RecheckAccountWrite.command.ts";
import { RequireAccountResolution } from "./RequireAccountResolution.command.ts";
import { AccountWriteRetried } from "./RetryAccountResolution.command.ts";
import { OnboardingSubmitted, SubmissionRepeated } from "./Submit.command.ts";

// Outlasts the 60 s lease the first delivery takes on the policy's inbox drain (LEASE_MS, @alchemy.run/domain
// src/DurableObjects.ts:531, as patched), so that lease never turns the recheck's delivery away.
const recheckAfter = { minutes: 2 };

export class AccountWrite extends Domain.Policy(
  "AccountWrite",
  {
    from: ClientOnboarding,
    on: [OnboardingSubmitted, SubmissionRepeated, AccountWriteRechecked, AccountWriteRetried],
  },
  {
    description:
      "After a submit, a repeat, a recheck or a retry, while that attempt is still pending and its case has not expired, arms a recheck 2 minutes after the event, marks the account onboarded, then sends CompleteOnboarding or, when the account cannot be written, RequireAccountResolution.",
  },
) {}

/** Every send carries `accountResolution`, the Worker's parsed ACCOUNT_RESOLUTION, as its authority. */
export const accountWriteLive = (accountResolution: AccountResolution, timings: AccountCaseTimings) =>
  AccountWrite.toLayer(
    Effect.gen(function* () {
      const accountStatus = yield* AccountStatus;
      const onboardings = yield* ClientOnboarding;
      const deadline = yield* DeliveryDeadline;

      return Effect.fn(
        function* ({ source, event, envelope }) {
          const attempt = Predicate.isTagged(event, "OnboardingSubmitted") ? firstAttempt : event.attempt;

          // A delivery from an aggregate carries no state (@alchemy.run/domain src/Kernel.ts:1273), and the queue
          // may run one after later commits, so read the current one.
          const current = yield* onboardings.get(source);
          const now = yield* DateTime.now;

          if (!isPendingAttempt(current, attempt) || isPastExpiry(current, now, timings)) {
            return;
          }

          // Each trigger names its own recheck, so only its redelivery arms the name again, as the same arming, which
          // the host leaves as it is (@alchemy.run/domain src/DurableObjects.ts:2611-2624, as patched).
          yield* onboardings.schedule(RecheckAccountWrite.make({ userId: source.id }), {
            at: DateTime.add(envelope.at, recheckAfter),
            commandId: `recheck:${envelope.seq}`,
          });

          const outcome = yield* accountStatus.markOnboarded({ userId: source.id }).pipe(
            Effect.as(CompleteOnboarding.make({ userId: source.id, attempt })),
            Effect.catchTag("AccountNotWritable", ({ reason }) =>
              Effect.succeed(RequireAccountResolution.make({ userId: source.id, attempt, reason })),
            ),
          );

          yield* onboardings.send(outcome).pipe(Effect.provideService(AccountResolutionAuthority, accountResolution));
        },
        Effect.timeout(deadline),
        // Domain annotates the line with the delivery's domain.key, domain.seq and domain.event (@alchemy.run/domain
        // src/Kernel.ts:187-191, :2450-2454); userId is the field the other onboarding lines name the client by.
        (effect, { source }) =>
          Effect.tapErrorTag(effect, "TimeoutError", () =>
            Effect.logError("Account write delivery timed out").pipe(Effect.annotateLogs({ userId: source.id })),
          ),
        Effect.orDie,
      );
    }),
  );
