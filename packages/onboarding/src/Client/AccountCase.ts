import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Schema from "effect/Schema";

import type * as Domain from "@alchemy.run/domain";

/** The `seq` of the event that opened an account case. Domain numbers a stream's events from 1. */
export const AccountCaseSeq = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).pipe(Schema.brand("AccountCaseSeq"));

export type AccountCaseSeq = typeof AccountCaseSeq.Type;

/** The `seq` of the event an erase removes a workflow's history through, such as `AccountCaseExpired`. */
export const ErasedThrough = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).pipe(Schema.brand("ErasedThrough"));

export type ErasedThrough = typeof ErasedThrough.Type;

export const erasedThroughOf = (envelope: Pick<Domain.Aggregate.Envelope, "seq">): ErasedThrough =>
  ErasedThrough.make(envelope.seq);

/** An unresolved account write, anchored at its first permanent failure. */
export const AccountCase = Schema.Struct({ openedAt: Schema.DateTimeUtc, openedSeq: AccountCaseSeq });

export type AccountCase = typeof AccountCase.Type;

export const openAccountCase = (at: DateTime.Utc, envelope: Pick<Domain.Aggregate.Envelope, "seq">): AccountCase =>
  AccountCase.make({ openedAt: at, openedSeq: AccountCaseSeq.make(envelope.seq) });

export const caseTimerIds = (openedSeq: AccountCaseSeq) =>
  ({
    review: `case-review:${openedSeq}`,
    finalNotice: `case-final:${openedSeq}`,
    expiry: `case-expire:${openedSeq}`,
  }) as const;

/** How long after its opening a case is reviewed, warned and expired. */
export type AccountCaseTimings = {
  readonly review: Duration.Duration;
  readonly finalNotice: Duration.Duration;
  readonly expiry: Duration.Duration;
};

export const accountCaseTimings: AccountCaseTimings = {
  review: Duration.days(7),
  finalNotice: Duration.days(28),
  expiry: Duration.days(30),
};

export const caseClock = ({ openedAt }: Pick<AccountCase, "openedAt">, timings: AccountCaseTimings) => ({
  openedAt,
  reviewAt: DateTime.addDuration(openedAt, timings.review),
  finalNoticeAt: DateTime.addDuration(openedAt, timings.finalNotice),
  expiresAt: DateTime.addDuration(openedAt, timings.expiry),
});
