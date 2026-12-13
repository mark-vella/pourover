import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";

import { AccountStatus } from "../src/AccountStatus.external.ts";
import { AbandonAccountResolution, AccountWriteAbandoned } from "../src/Client/AbandonAccountResolution.command.ts";
import { TermsAccepted } from "../src/Client/AcceptTerms.command.ts";
import * as AccountCase from "../src/Client/AccountCase.ts";
import { AccountCaseAlert, type AccountCaseAlertStage } from "../src/Client/AccountCaseAlert.external.ts";
import { AccountResolutionAuthority } from "../src/Client/AccountResolutionAuthority.context.ts";
import * as AccountWriteOutcome from "../src/Client/AccountWriteOutcome.ts";
import * as CaseStore from "../src/Client/CaseStore.external.ts";
import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { ClientOnboardingState } from "../src/Client/ClientOnboardingState.ts";
import { OnboardingCompleted } from "../src/Client/CompleteOnboarding.command.ts";
import { CaseErased } from "../src/Client/ConfirmCaseErased.command.ts";
import { AccountCaseExpired, ExpireAccountCase } from "../src/Client/ExpireAccountCase.command.ts";
import { MaintenanceNotApplicable } from "../src/Client/MaintenanceNotApplicable.rejection.ts";
import { MaintenanceRequestId, maintenanceCommandIdOf } from "../src/Client/MaintenanceRequestId.ts";
import { AccountWriteRechecked, RecheckAccountWrite } from "../src/Client/RecheckAccountWrite.command.ts";
import { ReminderMail } from "../src/Client/ReminderMail.external.ts";
import { ReminderOffsets } from "../src/Client/ReminderOffsets.ts";
import { AccountResolutionRequired, RequireAccountResolution } from "../src/Client/RequireAccountResolution.command.ts";
import { MaintenanceDecision, ResolveAccountResolution } from "../src/Client/ResolveAccountResolution.command.ts";
import { AccountWriteRetried, RetryAccountResolution } from "../src/Client/RetryAccountResolution.command.ts";
import * as ReviewAccountCase from "../src/Client/ReviewAccountCase.command.ts";
import { ProfileSaved } from "../src/Client/SaveProfile.command.ts";
import { OnboardingSubmitted } from "../src/Client/Submit.command.ts";
import { Onboarding, onboardingHandlers } from "../src/Onboarding.model.ts";
import type { Profile } from "../src/Profile.ts";
import { UserId } from "../src/UserId.ts";

const story = Story.make(Onboarding, {
  layer: onboardingHandlers("record", AccountCase.accountCaseTimings).pipe(Layer.provide(ReminderOffsets.layer)),
  stub: [AccountStatus, ReminderMail, AccountCaseAlert, CaseStore.CaseStore],
});

const sam = ClientOnboarding.ref("u-sam");

const at = (iso: string) => DateTime.makeUnsafe(iso);

const profile: Profile = { displayName: "Sam", countryCode: "MT" };

const termsAt = at("2026-10-27T09:00:00Z");

const submittedAt = at("2026-10-27T10:00:00Z");

const openedAt = at("2026-10-27T10:00:05Z");

const expiresAt = at("2026-11-26T10:00:05Z");

const opened = AccountCase.AccountCaseSeq.make(4);

const secondAttempt = AccountWriteOutcome.AccountWriteAttempt.make(2);

const retry = AccountWriteOutcome.AccountResolutionRequestId.make("retry-1");

const finishing = Story.given(
  sam,
  ProfileSaved.make({ profile }),
  TermsAccepted.make({ at: termsAt }),
  OnboardingSubmitted.make({ at: submittedAt }),
);

const recording = Story.provide(AccountResolutionAuthority, "record");

const opensCase = [
  finishing,
  recording,
  Story.clock("2026-10-27T10:00:05Z"),
  Story.when(
    RequireAccountResolution.make({
      userId: sam.id,
      attempt: AccountWriteOutcome.firstAttempt,
      reason: "missing-user",
    }),
  ),
  Story.then(
    sam,
    AccountResolutionRequired.make({ at: openedAt, attempt: AccountWriteOutcome.firstAttempt, reason: "missing-user" }),
  ),
];

const reviewDue = (stage: ReviewAccountCase.AccountCaseReviewStage) =>
  ReviewAccountCase.AccountCaseReviewDue.make({ stage, openedSeq: opened, openedAt });

const alerted = (stage: AccountCaseAlertStage) => [
  Story.call(AccountCaseAlert.raise, { userId: UserId.make("u-sam"), stage, expiresAt }),
  Story.succeed(AccountCaseAlert.raise, undefined),
];

const erasedAndConfirmed = (through: number, mode: CaseStore.CaseErasureMode = "unresolved") => {
  const confirmation =
    mode === "unresolved"
      ? [
          ...alerted("expired"),
          Story.then(sam, CaseErased.make({ at: expiresAt, through: AccountCase.ErasedThrough.make(through) })),
        ]
      : [];

  return [
    Story.call(CaseStore.CaseStore.erase, {
      userId: UserId.make("u-sam"),
      through: AccountCase.ErasedThrough.make(through),
      openedSeq: opened,
      mode,
    }),
    Story.succeed(
      CaseStore.CaseStore.erase,
      CaseStore.CaseErasureResult.cases.Erased.make({
        counts: { events: 0, receipts: 0, outbox: 0, scheduled: 0, inbox: 0 },
      }),
    ),
    ...confirmation,
  ];
};

const expired = (outcome: CaseStore.CaseErasureMode, on: string) =>
  AccountCaseExpired.make({ at: at(on), openedSeq: opened, openedAt, outcome });

describe("AccountCaseRetention timers", () => {
  it.effect("reviews at 7 days, warns at 28 and expires at 30 from the first permanent failure", () =>
    story(
      ...opensCase,
      Story.clock("2026-11-03T10:00:04Z"),
      Story.then(sam),
      Story.clock("2026-11-03T10:00:05Z"),
      Story.then(sam, reviewDue("review")),
      ...alerted("review"),
      Story.clock("2026-11-24T10:00:04Z"),
      Story.then(sam),
      Story.clock("2026-11-24T10:00:05Z"),
      Story.then(sam, reviewDue("final-notice")),
      ...alerted("final-notice"),
      Story.clock("2026-11-26T10:00:04Z"),
      Story.then(sam),
      Story.clock("2026-11-26T10:00:05Z"),
      Story.then(sam, expired("unresolved", "2026-11-26T10:00:05Z")),
      Story.state(sam, (state) =>
        expect(state).toStrictEqual(
          ClientOnboardingState.cases.Expired.make({
            reminders: "active",
            expiredAt: expiresAt,
            caseOpenedAt: openedAt,
            erasedThrough: AccountCase.ErasedThrough.make(7),
          }),
        ),
      ),
      ...erasedAndConfirmed(7),
    ),
  );

  it.effect("fires every case timer though commands were sent under their names before the case opened", () =>
    story(
      finishing,
      recording,
      Story.clock("2026-10-27T10:00:00Z"),
      Story.when(ReviewAccountCase.ReviewAccountCase.make({ userId: sam.id, stage: "review", openedSeq: opened }), {
        commandId: "case-review:4",
      }),
      Story.when(
        ReviewAccountCase.ReviewAccountCase.make({ userId: sam.id, stage: "final-notice", openedSeq: opened }),
        {
          commandId: "case-final:4",
        },
      ),
      Story.when(ExpireAccountCase.make({ userId: sam.id, openedSeq: opened }), { commandId: "case-expire:4" }),
      Story.then(sam),
      ...opensCase.slice(2),
      Story.clock("2026-11-03T10:00:05Z"),
      Story.then(sam, reviewDue("review")),
      ...alerted("review"),
      Story.clock("2026-11-24T10:00:05Z"),
      Story.then(sam, reviewDue("final-notice")),
      ...alerted("final-notice"),
      Story.clock("2026-11-26T10:00:05Z"),
      Story.then(sam, expired("unresolved", "2026-11-26T10:00:05Z")),
      ...erasedAndConfirmed(7),
    ),
  );

  it.effect("keeps every timer at its first time across a retry and a second failure", () =>
    story(
      ...opensCase,
      Story.clock("2026-10-28T09:00:00Z"),
      Story.when(
        RetryAccountResolution.make({ userId: sam.id, attempt: AccountWriteOutcome.firstAttempt, requestId: retry }),
      ),
      Story.then(
        sam,
        AccountWriteRetried.make({ at: at("2026-10-28T09:00:00Z"), attempt: secondAttempt, requestId: retry }),
      ),
      Story.call(AccountStatus.markOnboarded, { userId: UserId.make("u-sam") }),
      Story.clock("2026-10-28T09:00:05Z"),
      Story.when(
        RequireAccountResolution.make({ userId: sam.id, attempt: secondAttempt, reason: "disallowed-status" }),
      ),
      Story.then(
        sam,
        AccountResolutionRequired.make({
          at: at("2026-10-28T09:00:05Z"),
          attempt: secondAttempt,
          reason: "disallowed-status",
        }),
      ),
      Story.succeed(AccountStatus.markOnboarded, undefined),
      Story.then(sam),
      Story.clock("2026-11-03T10:00:05Z"),
      Story.then(sam, reviewDue("review")),
      ...alerted("review"),
      Story.clock("2026-11-04T09:00:05Z"),
      Story.then(sam),
      Story.clock("2026-11-24T10:00:05Z"),
      Story.then(sam, reviewDue("final-notice")),
      ...alerted("final-notice"),
      Story.clock("2026-11-26T10:00:05Z"),
      Story.then(sam, expired("unresolved", "2026-11-26T10:00:05Z")),
      ...erasedAndConfirmed(9),
      Story.clock("2026-11-27T09:00:05Z"),
      Story.then(sam),
    ),
  );

  it.effect("reviews a case once when a retry fails again after its review", () =>
    story(
      ...opensCase,
      Story.clock("2026-11-03T10:00:05Z"),
      Story.then(sam, reviewDue("review")),
      ...alerted("review"),
      Story.clock("2026-11-04T09:00:00Z"),
      Story.when(
        RetryAccountResolution.make({ userId: sam.id, attempt: AccountWriteOutcome.firstAttempt, requestId: retry }),
      ),
      Story.then(
        sam,
        AccountWriteRetried.make({ at: at("2026-11-04T09:00:00Z"), attempt: secondAttempt, requestId: retry }),
      ),
      Story.call(AccountStatus.markOnboarded, { userId: UserId.make("u-sam") }),
      Story.when(RequireAccountResolution.make({ userId: sam.id, attempt: secondAttempt, reason: "missing-user" })),
      Story.then(
        sam,
        AccountResolutionRequired.make({
          at: at("2026-11-04T09:00:00Z"),
          attempt: secondAttempt,
          reason: "missing-user",
        }),
      ),
      Story.succeed(AccountStatus.markOnboarded, undefined),
      Story.clock("2026-11-04T09:00:01Z"),
      Story.then(sam),
      Story.clock("2026-11-24T10:00:05Z"),
      Story.then(sam, reviewDue("final-notice")),
      ...alerted("final-notice"),
    ),
  );
});

describe("AccountCaseRetention anchor", () => {
  it.effect("records nothing for a timer that names another case's opening seq", () =>
    story(
      ...opensCase,
      Story.clock("2026-10-28T10:00:00Z"),
      Story.when(
        ReviewAccountCase.ReviewAccountCase.make({
          userId: sam.id,
          stage: "review",
          openedSeq: AccountCase.AccountCaseSeq.make(5),
        }),
      ),
      Story.when(ExpireAccountCase.make({ userId: sam.id, openedSeq: AccountCase.AccountCaseSeq.make(3) })),
      Story.then(sam),
      Story.state(sam, (state) => expect(state._tag).toBe("Finishing")),
    ),
  );
});

describe("AccountCaseRetention expiry", () => {
  it.effect("expires an abandoned case at its deadline", () =>
    story(
      ...opensCase,
      Story.clock("2026-10-28T09:00:00Z"),
      Story.when(
        AbandonAccountResolution.make({ userId: sam.id, attempt: AccountWriteOutcome.firstAttempt, requestId: retry }),
      ),
      Story.then(
        sam,
        AccountWriteAbandoned.make({
          at: at("2026-10-28T09:00:00Z"),
          attempt: AccountWriteOutcome.firstAttempt,
          requestId: retry,
        }),
      ),
      Story.clock("2026-11-03T10:00:05Z"),
      Story.then(sam, reviewDue("review")),
      ...alerted("review"),
      Story.clock("2026-11-24T10:00:05Z"),
      Story.then(sam, reviewDue("final-notice")),
      ...alerted("final-notice"),
      Story.clock("2026-11-26T10:00:05Z"),
      Story.then(sam, expired("unresolved", "2026-11-26T10:00:05Z")),
      Story.state(sam, (state) =>
        expect(state).toStrictEqual(
          ClientOnboardingState.cases.Expired.make({
            reminders: "active",
            expiredAt: expiresAt,
            caseOpenedAt: openedAt,
            erasedThrough: AccountCase.ErasedThrough.make(8),
          }),
        ),
      ),
      ...erasedAndConfirmed(8),
    ),
  );

  it.effect("expires a case whose retried write is still pending, and its late success completes nothing", () =>
    story(
      ...opensCase,
      Story.clock("2026-11-03T10:00:05Z"),
      Story.then(sam, reviewDue("review")),
      ...alerted("review"),
      Story.clock("2026-11-24T10:00:05Z"),
      Story.then(sam, reviewDue("final-notice")),
      ...alerted("final-notice"),
      Story.clock("2026-11-25T09:00:00Z"),
      Story.when(
        RetryAccountResolution.make({ userId: sam.id, attempt: AccountWriteOutcome.firstAttempt, requestId: retry }),
      ),
      Story.then(
        sam,
        AccountWriteRetried.make({ at: at("2026-11-25T09:00:00Z"), attempt: secondAttempt, requestId: retry }),
      ),
      Story.call(AccountStatus.markOnboarded, { userId: UserId.make("u-sam") }),
      Story.clock("2026-11-26T10:00:05Z"),
      Story.then(sam, expired("unresolved", "2026-11-26T10:00:05Z")),
      Story.succeed(AccountStatus.markOnboarded, undefined),
      Story.then(sam),
      Story.state(sam, (state) => expect(state._tag).toBe("Expired")),
      ...erasedAndConfirmed(8),
    ),
  );

  it.effect("expires a resolved case's history at its first deadline, keeping the completed profile", () =>
    story(
      ...opensCase,
      Story.clock("2026-10-28T09:00:00Z"),
      Story.when(
        RetryAccountResolution.make({ userId: sam.id, attempt: AccountWriteOutcome.firstAttempt, requestId: retry }),
      ),
      Story.then(
        sam,
        AccountWriteRetried.make({ at: at("2026-10-28T09:00:00Z"), attempt: secondAttempt, requestId: retry }),
      ),
      Story.call(AccountStatus.markOnboarded, { userId: UserId.make("u-sam") }),
      Story.succeed(AccountStatus.markOnboarded, undefined),
      Story.then(sam, OnboardingCompleted.make({ at: at("2026-10-28T09:00:00Z") })),
      Story.clock("2026-11-24T10:00:05Z"),
      Story.then(sam),
      Story.clock("2026-11-26T10:00:04Z"),
      Story.then(sam),
      Story.clock("2026-11-26T10:00:05Z"),
      Story.then(sam, expired("resolved", "2026-11-26T10:00:05Z")),
      ...erasedAndConfirmed(7, "resolved"),
      Story.state(sam, (state) =>
        expect(state).toStrictEqual(
          ClientOnboardingState.cases.Completed.make({
            profile,
            termsAcceptedAt: termsAt,
            submittedAt,
            completedAt: at("2026-10-28T09:00:00Z"),
          }),
        ),
      ),
    ),
  );
});

const unarmedCase = Story.given(
  sam,
  ProfileSaved.make({ profile }),
  TermsAccepted.make({ at: termsAt }),
  OnboardingSubmitted.make({ at: submittedAt }),
  AccountResolutionRequired.make({ at: openedAt, attempt: AccountWriteOutcome.firstAttempt, reason: "missing-user" }),
);

const request = MaintenanceRequestId.make("0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");

const resolve = (action: "retry" | "abandon") =>
  Story.when(
    ResolveAccountResolution.make({
      userId: sam.id,
      action,
      attempt: AccountWriteOutcome.firstAttempt,
      requestId: request,
    }),
    {
      commandId: maintenanceCommandIdOf(request),
    },
  );

describe("AccountCaseRetention guards", () => {
  it.effect("refuses maintenance on a case at its deadline though its expiry has not fired, and records nothing", () =>
    story(
      unarmedCase,
      recording,
      Story.clock("2026-11-26T10:00:05Z"),
      resolve("retry"),
      Story.rejected(MaintenanceNotApplicable.make({})),
      resolve("abandon"),
      Story.rejected(MaintenanceNotApplicable.make({})),
      Story.when(
        RetryAccountResolution.make({ userId: sam.id, attempt: AccountWriteOutcome.firstAttempt, requestId: retry }),
      ),
      Story.when(
        AbandonAccountResolution.make({ userId: sam.id, attempt: AccountWriteOutcome.firstAttempt, requestId: retry }),
      ),
      Story.then(sam),
      Story.state(sam, (state) =>
        expect(state).toStrictEqual(
          ClientOnboardingState.cases.Finishing.make({
            reminders: "active",
            profile,
            termsAcceptedAt: termsAt,
            submittedAt,
            accountWrite: AccountWriteOutcome.AccountWriteOutcome.cases.ResolutionRequired.make({
              attempt: AccountWriteOutcome.firstAttempt,
              reason: "missing-user",
              at: openedAt,
            }),
            case: AccountCase.AccountCase.make({ openedAt, openedSeq: opened }),
          }),
        ),
      ),
    ),
  );

  it.effect("retries a case one second before its deadline", () =>
    story(
      unarmedCase,
      recording,
      Story.clock("2026-11-26T10:00:04Z"),
      resolve("retry"),
      Story.then(
        sam,
        AccountWriteRetried.make({ at: at("2026-11-26T10:00:04Z"), attempt: secondAttempt, requestId: request }),
      ),
      Story.replied({
        decision: MaintenanceDecision.cases.Retried.make({
          requestId: request,
          decidedAt: at("2026-11-26T10:00:04Z"),
          nextAttempt: secondAttempt,
        }),
      }),
      Story.call(AccountStatus.markOnboarded, { userId: UserId.make("u-sam") }),
      Story.succeed(AccountStatus.markOnboarded, undefined),
      Story.then(sam, OnboardingCompleted.make({ at: at("2026-11-26T10:00:04Z") })),
    ),
  );

  const pendingPastDeadline = [
    unarmedCase,
    recording,
    Story.given(
      sam,
      AccountWriteRetried.make({ at: at("2026-11-26T10:00:00Z"), attempt: secondAttempt, requestId: retry }),
    ),
    Story.clock("2026-11-26T10:02:00Z"),
    Story.when(RecheckAccountWrite.make({ userId: sam.id })),
    Story.then(sam, AccountWriteRechecked.make({ at: at("2026-11-26T10:02:00Z"), attempt: secondAttempt })),
  ];

  it.effect("skips the account write when its delivery runs past the deadline before the expiry fires", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-26T10:00:05Z"));

      yield* story(...pendingPastDeadline, Story.clock("2026-11-26T10:04:00Z"), Story.then(sam));
    }),
  );

  it.effect("writes the account when the same delivery runs before the deadline", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-26T10:00:04Z"));

      yield* story(
        ...pendingPastDeadline,
        Story.call(AccountStatus.markOnboarded, { userId: UserId.make("u-sam") }),
        Story.succeed(AccountStatus.markOnboarded, undefined),
        Story.then(sam, OnboardingCompleted.make({ at: at("2026-11-26T10:02:00Z") })),
      );
    }),
  );
});
