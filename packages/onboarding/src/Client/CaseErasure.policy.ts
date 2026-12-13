import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";

import * as Domain from "@alchemy.run/domain";

import { AccountStatus } from "../AccountStatus.external.ts";
import type { UserId } from "../UserId.ts";
import * as AccountCase from "./AccountCase.ts";
import { AccountCaseAlert } from "./AccountCaseAlert.external.ts";
import { CaseStore } from "./CaseStore.external.ts";
import { ClientOnboarding, expiredThrough } from "./ClientOnboarding.aggregate.ts";
import type { ClientOnboardingState } from "./ClientOnboardingState.ts";
import { ConfirmCaseErased } from "./ConfirmCaseErased.command.ts";
import { AccountDeletionRequested } from "./DeleteAccount.command.ts";
import { DeliveryDeadline } from "./DeliveryDeadline.ts";
import { AccountCaseExpired } from "./ExpireAccountCase.command.ts";
import { WorkflowExpired } from "./ExpireWorkflow.command.ts";

/** Policy that erases onboarding history after case expiry, account deletion, or workflow expiry and completes follow-up actions. */
export class CaseErasure extends Domain.Policy(
  "CaseErasure",
  {
    from: ClientOnboarding,
    on: [AccountCaseExpired, AccountDeletionRequested, WorkflowExpired],
  },
  {
    description:
      "Erases a client's onboarding history through the event after an expired workflow, and after an expired case or a requested deletion while the workflow still shows it; once an unresolved case is erased it raises the expiry alert and confirms the erase, and once a deletion is erased it deletes the auth user when that user is a client.",
  },
) {}

type ErasureStep<Event> = { readonly event: Event; readonly through: AccountCase.ErasedThrough };

const isErasable = (current: ClientOnboardingState, params: ErasureStep<AccountCaseExpired>) =>
  params.event.outcome === "unresolved"
    ? Option.isSome(expiredThrough(current, params.through))
    : Predicate.isTagged(current, "Completed") && current.case === undefined;

const isDeletedThrough = (current: ClientOnboardingState, through: AccountCase.ErasedThrough) =>
  Predicate.isTagged(current, "Deleted") && current.erasedThrough === through;

/** Creates the CaseErasure layer using the given case timing thresholds. */
export const caseErasureLive = (timings: AccountCase.AccountCaseTimings) =>
  CaseErasure.toLayer(
    Effect.gen(function* () {
      const caseStore = yield* CaseStore;
      const alert = yield* AccountCaseAlert;
      const accountStatus = yield* AccountStatus;
      const onboardings = yield* ClientOnboarding;
      const deadline = yield* DeliveryDeadline;

      const eraseCase = Effect.fnUntraced(function* (userId: UserId, params: ErasureStep<AccountCaseExpired>) {
        const { event, through } = params;
        const current = yield* onboardings.get(userId);

        if (!isErasable(current, { event, through })) {
          return;
        }

        const result = yield* caseStore.erase({
          userId,
          through,
          openedSeq: event.openedSeq,
          openedAt: event.openedAt,
          mode: event.outcome,
        });

        if (Predicate.isTagged(result, "Behind")) {
          yield* Effect.logWarning("Account case erase skipped").pipe(
            Effect.annotateLogs({ userId, openedSeq: event.openedSeq, mode: event.outcome }),
          );

          return;
        }

        if (event.outcome === "resolved") {
          return;
        }

        yield* alert.raise({ userId, stage: "expired", expiresAt: AccountCase.caseClock(event, timings).expiresAt });
        yield* onboardings.send(ConfirmCaseErased.make({ userId, through }));
      });

      const eraseDeletion = Effect.fnUntraced(function* (
        userId: UserId,
        params: ErasureStep<AccountDeletionRequested>,
      ) {
        const { event, through } = params;
        const current = yield* onboardings.get(userId);

        if (!isDeletedThrough(current, through)) {
          return;
        }

        const result = yield* caseStore.eraseDeletion({ userId, through, requestedAt: event.at });

        if (Predicate.isTagged(result, "Behind")) {
          yield* Effect.logWarning("Account deletion erase skipped").pipe(Effect.annotateLogs({ userId, through }));

          return;
        }

        yield* accountStatus
          .deleteAuthUser({ userId })
          .pipe(
            Effect.catchTag("AccountNotDeletable", () =>
              Effect.logError("Account not deletable").pipe(Effect.annotateLogs({ userId })),
            ),
          );
      });

      const eraseChurn = Effect.fnUntraced(function* (userId: UserId, params: ErasureStep<WorkflowExpired>) {
        const { event, through } = params;
        const { generation } = event;
        const result = yield* caseStore.eraseChurn({ userId, through, generation });

        if (Predicate.isTagged(result, "Behind")) {
          yield* Effect.logWarning("Workflow expiry erase skipped").pipe(
            Effect.annotateLogs({ userId, through, generation }),
          );
        }
      });

      return Effect.fn(
        function* (delivery) {
          const { source, event, envelope } = delivery;
          const through = AccountCase.erasedThroughOf(envelope);

          return yield* Match.valueTags(event, {
            AccountCaseExpired: (expired) => eraseCase(source.id, { event: expired, through }),
            AccountDeletionRequested: (requested) => eraseDeletion(source.id, { event: requested, through }),
            WorkflowExpired: (expired) => eraseChurn(source.id, { event: expired, through }),
          });
        },
        Effect.timeout(deadline),
        // Domain annotates the line with the delivery's domain.key, domain.seq and domain.event (@alchemy.run/domain
        // src/Kernel.ts:1437-1470); userId is the field the other onboarding lines name the client by.
        (effect, delivery) =>
          effect.pipe(
            Effect.tapErrorTag("TimeoutError", () =>
              Effect.logError("Case erasure delivery timed out").pipe(
                Effect.annotateLogs({ userId: delivery.source.id }),
              ),
            ),
          ),
        Effect.orDie,
      );
    }),
  );
