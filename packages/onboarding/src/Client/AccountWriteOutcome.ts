import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { AccountUnwritableReason } from "../AccountStatus.external.ts";

export const AccountWriteAttempt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).pipe(
  Schema.brand("AccountWriteAttempt"),
);

export type AccountWriteAttempt = typeof AccountWriteAttempt.Type;

export const firstAttempt = AccountWriteAttempt.make(1);

export const nextAttempt = (attempt: AccountWriteAttempt) => AccountWriteAttempt.make(attempt + 1);

/**
 * Every value written before attempts were numbered belongs to the first attempt. Drop the default once no retained
 * stage stores a SubmissionRepeated or AccountWriteRechecked event without one, and no running Worker sends
 * CompleteOnboarding without one.
 */
export const StoredAttempt = AccountWriteAttempt.pipe(Schema.withDecodingDefaultTypeKey(Effect.succeed(firstAttempt)));

export const AccountResolutionRequestId = Schema.NonEmptyString.pipe(Schema.brand("AccountResolutionRequestId"));

export type AccountResolutionRequestId = typeof AccountResolutionRequestId.Type;

export const AccountWriteOutcome = Schema.TaggedUnion({
  Pending: { attempt: AccountWriteAttempt },
  ResolutionRequired: { attempt: AccountWriteAttempt, reason: AccountUnwritableReason, at: Schema.DateTimeUtc },
  Abandoned: { attempt: AccountWriteAttempt, reason: AccountUnwritableReason, at: Schema.DateTimeUtc },
});

export type AccountWriteOutcome = typeof AccountWriteOutcome.Type;

export const pendingFirstAttempt = AccountWriteOutcome.cases.Pending.make({ attempt: firstAttempt });

/**
 * A Finishing state saved before outcomes were recorded is waiting on its first attempt. Drop the default once no
 * retained stage stores a Finishing state without one.
 */
export const StoredAccountWriteOutcome = AccountWriteOutcome.pipe(
  Schema.withDecodingDefaultTypeKey(Effect.succeed(pendingFirstAttempt)),
);
