import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { Profile } from "../Profile.ts";
import type { Progress } from "../Progress.ts";
import { AccountCase, type AccountCaseTimings, ErasedThrough, caseClock } from "./AccountCase.ts";
import { type AccountWriteAttempt, AccountWriteOutcome, StoredAccountWriteOutcome } from "./AccountWriteOutcome.ts";
import { StoredGeneration } from "./Generation.ts";

const ReminderPreference = Schema.Literals(["active", "stopped"]);

export type ReminderPreference = typeof ReminderPreference.Type;

const StoredReminderPreference = ReminderPreference.pipe(
  Schema.withDecodingDefaultTypeKey(Effect.succeed<ReminderPreference>("active")),
);

const needsProfile = {
  startedAt: Schema.DateTimeUtc,
  generation: StoredGeneration,
  reminders: StoredReminderPreference,
};

const needsTerms = { profile: Profile, generation: StoredGeneration, reminders: StoredReminderPreference };

const readyToSubmit = {
  profile: Profile,
  termsAcceptedAt: Schema.DateTimeUtc,
  generation: StoredGeneration,
  reminders: StoredReminderPreference,
};

const IncompleteState = Schema.TaggedUnion({
  NeedsProfile: needsProfile,
  NeedsTerms: needsTerms,
  ReadyToSubmit: readyToSubmit,
});

export const ClientOnboardingState = Schema.TaggedUnion({
  NotStarted: { reminders: StoredReminderPreference },
  NeedsProfile: needsProfile,
  NeedsTerms: needsTerms,
  ReadyToSubmit: readyToSubmit,
  Finishing: {
    profile: Profile,
    termsAcceptedAt: Schema.DateTimeUtc,
    submittedAt: Schema.DateTimeUtc,
    accountWrite: StoredAccountWriteOutcome,
    case: Schema.optionalKey(AccountCase),
    reminders: StoredReminderPreference,
  },
  Completed: {
    profile: Profile,
    termsAcceptedAt: Schema.DateTimeUtc,
    submittedAt: Schema.DateTimeUtc,
    completedAt: Schema.DateTimeUtc,
    case: Schema.optionalKey(AccountCase),
  },
  Churned: { churnedAt: Schema.DateTimeUtc, resume: IncompleteState },
  /** An account case past its deadline. Its events up to `erasedThrough` are erased or being erased. */
  Expired: {
    expiredAt: Schema.DateTimeUtc,
    caseOpenedAt: Schema.DateTimeUtc,
    erasedThrough: ErasedThrough,
    reminders: StoredReminderPreference,
  },
  /** A client asked for their account to be deleted. Its events up to `erasedThrough` are erased or being erased. */
  Deleted: { requestedAt: Schema.DateTimeUtc, erasedThrough: ErasedThrough },
});

export type ClientOnboardingState = typeof ClientOnboardingState.Type;

const finishing = (profile: Profile, termsAcceptedAt: DateTime.Utc, submittedAt: DateTime.Utc) =>
  ({ state: "finishing", profile, termsAcceptedAt, submittedAt }) as const;

export const toProgress = (state: ClientOnboardingState): Progress =>
  ClientOnboardingState.match(state, {
    NotStarted: (): Progress => ({ state: "not-started", next: ["profile"] }),
    NeedsProfile: (): Progress => ({ state: "in-progress", next: ["profile"] }),
    NeedsTerms: ({ profile }): Progress => ({ state: "in-progress", profile, next: ["profile", "terms"] }),
    ReadyToSubmit: ({ profile, termsAcceptedAt }): Progress => ({
      state: "in-progress",
      profile,
      termsAcceptedAt,
      next: ["profile", "submit"],
    }),
    Finishing: ({ profile, termsAcceptedAt, submittedAt, accountWrite }) =>
      AccountWriteOutcome.match(accountWrite, {
        Pending: (): Progress => ({
          ...finishing(profile, termsAcceptedAt, submittedAt),
          accountWrite: "pending",
          next: ["submit"],
        }),
        ResolutionRequired: (): Progress => ({
          ...finishing(profile, termsAcceptedAt, submittedAt),
          accountWrite: "resolution-required",
          next: [],
        }),
        Abandoned: (): Progress => ({
          ...finishing(profile, termsAcceptedAt, submittedAt),
          accountWrite: "abandoned",
          next: [],
        }),
      }),
    Completed: ({ profile, termsAcceptedAt, submittedAt }): Progress => ({
      state: "completed",
      profile,
      termsAcceptedAt,
      submittedAt,
      next: [],
    }),
    Churned: ({ resume }): Progress => ({ ...toProgress(resume), state: "churned" }),
    Expired: (): Progress => ({ state: "not-started", next: [] }),
    Deleted: (): Progress => ({ state: "not-started", next: [] }),
  });

export const caseOf = (state: ClientOnboardingState): Option.Option<AccountCase> =>
  ClientOnboardingState.match(state, {
    NotStarted: () => Option.none(),
    NeedsProfile: () => Option.none(),
    NeedsTerms: () => Option.none(),
    ReadyToSubmit: () => Option.none(),
    Finishing: (finishingState) => Option.fromUndefinedOr(finishingState.case),
    Completed: (completed) => Option.fromUndefinedOr(completed.case),
    Churned: () => Option.none(),
    Expired: () => Option.none(),
    Deleted: () => Option.none(),
  });

export const isPastExpiry = (state: ClientOnboardingState, now: DateTime.Utc, timings: AccountCaseTimings) =>
  Option.exists(caseOf(state), (accountCase) =>
    DateTime.isGreaterThanOrEqualTo(now, caseClock(accountCase, timings).expiresAt),
  );

export const accountWriteOf = (state: ClientOnboardingState): Option.Option<AccountWriteOutcome> =>
  Predicate.isTagged(state, "Finishing") ? Option.some(state.accountWrite) : Option.none();

export const pendingAttempt = (state: ClientOnboardingState): Option.Option<AccountWriteAttempt> =>
  Option.flatMap(accountWriteOf(state), (outcome) =>
    Predicate.isTagged(outcome, "Pending") ? Option.some(outcome.attempt) : Option.none(),
  );

export const isPendingAttempt = (state: ClientOnboardingState, attempt: AccountWriteAttempt) =>
  Option.contains(pendingAttempt(state), attempt);
