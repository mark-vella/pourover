import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { AccountUnwritableReason } from "./AccountStatus.external.ts";
import { type AccountCaseTimings, caseClock } from "./Client/AccountCase.ts";
import { AccountWriteAttempt, AccountWriteOutcome } from "./Client/AccountWriteOutcome.ts";
import { ClientOnboardingState, caseOf } from "./Client/ClientOnboardingState.ts";
import { CLIENT_MAINTENANCE_PATH } from "./ClientMaintenanceApi.api.ts";
import { UserId } from "./UserId.ts";

export const CLIENT_MAINTENANCE_INSPECT_PATH = `${CLIENT_MAINTENANCE_PATH}/inspect`;

/** The JSON body of an inspect request. */
export const InspectRequest = Schema.Struct({ target: UserId });

const CaseClock = Schema.Struct({
  openedAt: Schema.DateTimeUtc,
  reviewAt: Schema.DateTimeUtc,
  expiresAt: Schema.DateTimeUtc,
});

const clocked = { clock: Schema.optionalKey(CaseClock) };

const NotStarted = Schema.TaggedStruct("NotStarted", {});

const NotFinishing = Schema.TaggedStruct("NotFinishing", {});

const Pending = Schema.TaggedStruct("Pending", { attempt: AccountWriteAttempt, ...clocked });

const resolution = {
  attempt: AccountWriteAttempt,
  reason: AccountUnwritableReason,
  at: Schema.DateTimeUtc,
  ...clocked,
};

const ResolutionRequired = Schema.TaggedStruct("ResolutionRequired", resolution);

const Abandoned = Schema.TaggedStruct("Abandoned", resolution);

const Completed = Schema.TaggedStruct("Completed", clocked);

const Expired = Schema.TaggedStruct("Expired", { expiredAt: Schema.DateTimeUtc, caseOpenedAt: Schema.DateTimeUtc });

const Deleted = Schema.TaggedStruct("Deleted", { requestedAt: Schema.DateTimeUtc });

/**
 * The JSON body of an admitted inspect answer: the target's account write outcome while it is finishing, otherwise
 * only its stage, the clock of any case it holds, and nothing of its profile.
 */
export const CaseDiagnostic = Schema.Union([
  NotStarted,
  NotFinishing,
  Pending,
  ResolutionRequired,
  Abandoned,
  Completed,
  Expired,
  Deleted,
]);

export type CaseDiagnostic = typeof CaseDiagnostic.Type;

export const diagnose = (state: ClientOnboardingState, timings: AccountCaseTimings): CaseDiagnostic => {
  const clock = Option.match(caseOf(state), {
    onNone: () => ({}),
    onSome: (accountCase) => {
      const { openedAt, reviewAt, expiresAt } = caseClock(accountCase, timings);

      return { clock: { openedAt, reviewAt, expiresAt } };
    },
  });

  return ClientOnboardingState.match(state, {
    NotStarted: () => NotStarted.make({}),
    NeedsProfile: () => NotFinishing.make({}),
    NeedsTerms: () => NotFinishing.make({}),
    ReadyToSubmit: () => NotFinishing.make({}),
    Finishing: ({ accountWrite }) =>
      AccountWriteOutcome.match(accountWrite, {
        Pending: ({ attempt }) => Pending.make({ attempt, ...clock }),
        ResolutionRequired: ({ attempt, reason, at }) => ResolutionRequired.make({ attempt, reason, at, ...clock }),
        Abandoned: ({ attempt, reason, at }) => Abandoned.make({ attempt, reason, at, ...clock }),
      }),
    Completed: () => Completed.make(clock),
    Churned: () => NotFinishing.make({}),
    Expired: ({ expiredAt, caseOpenedAt }) => Expired.make({ expiredAt, caseOpenedAt }),
    Deleted: ({ requestedAt }) => Deleted.make({ requestedAt }),
  });
};
