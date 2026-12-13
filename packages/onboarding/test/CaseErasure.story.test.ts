import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";

import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";

import { AccountStatus } from "../src/AccountStatus.external.ts";
import { TermsAccepted } from "../src/Client/AcceptTerms.command.ts";
import * as AccountCase from "../src/Client/AccountCase.ts";
import { AccountCaseAlert } from "../src/Client/AccountCaseAlert.external.ts";
import { AccountResolutionAuthority } from "../src/Client/AccountResolutionAuthority.context.ts";
import * as AccountWriteOutcome from "../src/Client/AccountWriteOutcome.ts";
import { CaseErasureResult, CaseStore } from "../src/Client/CaseStore.external.ts";
import { Churned } from "../src/Client/ChurnClient.command.ts";
import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { ClientOnboardingState } from "../src/Client/ClientOnboardingState.ts";
import { OnboardingCompleted } from "../src/Client/CompleteOnboarding.command.ts";
import { CaseErased, ConfirmCaseErased } from "../src/Client/ConfirmCaseErased.command.ts";
import { AccountCaseExpired } from "../src/Client/ExpireAccountCase.command.ts";
import { Generation } from "../src/Client/Generation.ts";
import { ReminderMail } from "../src/Client/ReminderMail.external.ts";
import { ReminderOffsets } from "../src/Client/ReminderOffsets.ts";
import { AccountResolutionRequired, RequireAccountResolution } from "../src/Client/RequireAccountResolution.command.ts";
import { AccountWriteRetried, RetryAccountResolution } from "../src/Client/RetryAccountResolution.command.ts";
import { AccountCaseReviewDue } from "../src/Client/ReviewAccountCase.command.ts";
import { ProfileSaved } from "../src/Client/SaveProfile.command.ts";
import { OnboardingStarted, StartOnboarding } from "../src/Client/StartOnboarding.command.ts";
import { RemindersStopped, StopReminders } from "../src/Client/StopReminders.command.ts";
import { OnboardingSubmitted } from "../src/Client/Submit.command.ts";
import { CurrentActor } from "../src/CurrentActor.context.ts";
import { Onboarding, onboardingHandlers } from "../src/Onboarding.model.ts";
import type { Profile } from "../src/Profile.ts";
import { UserId } from "../src/UserId.ts";

const story = Story.make(Onboarding, {
  layer: onboardingHandlers("record", AccountCase.accountCaseTimings).pipe(Layer.provide(ReminderOffsets.layer)),
  stub: [AccountStatus, ReminderMail, AccountCaseAlert, CaseStore],
});

const sam = ClientOnboarding.ref("u-sam");

const samId = UserId.make("u-sam");

const at = (iso: string) => DateTime.makeUnsafe(iso);

const profile: Profile = { displayName: "Sam", countryCode: "MT" };

const termsAt = at("2026-10-27T09:00:00Z");

const submittedAt = at("2026-10-27T10:00:00Z");

const openedAt = at("2026-10-27T10:00:05Z");

const expiry = "2026-11-26T10:00:05Z";

const expiresAt = at(expiry);

const recording = Story.provide(AccountResolutionAuthority, "record");

const asSam = Story.provide(CurrentActor, { userId: "u-sam", role: "client", status: "created" });

const counts = { events: 5, receipts: 4, outbox: 1, scheduled: 3, inbox: 0 };

const erased = CaseErasureResult.cases.Erased.make({ counts });

const stoppedCase = [
  Story.given(
    sam,
    ProfileSaved.make({ profile }),
    RemindersStopped.make({ at: termsAt }),
    TermsAccepted.make({ at: termsAt }),
    OnboardingSubmitted.make({ at: submittedAt }),
  ),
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

const opened = AccountCase.AccountCaseSeq.make(5);

const toExpiry = [
  Story.clock("2026-11-03T10:00:05Z"),
  Story.then(sam, AccountCaseReviewDue.make({ stage: "review", openedSeq: opened, openedAt })),
  Story.call(AccountCaseAlert.raise, { stage: "review" }),
  Story.succeed(AccountCaseAlert.raise, undefined),
  Story.clock("2026-11-24T10:00:05Z"),
  Story.then(sam, AccountCaseReviewDue.make({ stage: "final-notice", openedSeq: opened, openedAt })),
  Story.call(AccountCaseAlert.raise, { stage: "final-notice" }),
  Story.succeed(AccountCaseAlert.raise, undefined),
  Story.clock(expiry),
];

const expired = (outcome: "unresolved" | "resolved") =>
  AccountCaseExpired.make({ at: expiresAt, openedSeq: opened, openedAt, outcome });

describe("CaseErasure on an unresolved case", () => {
  it.effect("erases the history through the expiry event, alerts, and starts the workflow over at the next seq", () =>
    story(
      ...stoppedCase,
      ...toExpiry,
      Story.then(sam, expired("unresolved")),
      Story.state(sam, (state) =>
        expect(state).toStrictEqual(
          ClientOnboardingState.cases.Expired.make({
            expiredAt: expiresAt,
            caseOpenedAt: openedAt,
            erasedThrough: AccountCase.ErasedThrough.make(8),
            reminders: "stopped",
          }),
        ),
      ),
      Story.call(CaseStore.erase, {
        userId: samId,
        through: AccountCase.ErasedThrough.make(8),
        openedSeq: opened,
        mode: "unresolved",
      }),
      Story.succeed(CaseStore.erase, erased),
      Story.call(AccountCaseAlert.raise, { userId: samId, stage: "expired", expiresAt }),
      Story.succeed(AccountCaseAlert.raise, undefined),
      Story.then(sam, CaseErased.make({ at: expiresAt, through: AccountCase.ErasedThrough.make(8) })),
      Story.state(sam, (state) =>
        expect(state).toStrictEqual(ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" })),
      ),
      asSam,
      Story.clock("2026-11-27T09:00:00Z"),
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.then(sam, OnboardingStarted.make({ at: at("2026-11-27T09:00:00Z") })),
      Story.state(sam, (state) =>
        expect(state).toStrictEqual(
          ClientOnboardingState.cases.NeedsProfile.make({
            startedAt: at("2026-11-27T09:00:00Z"),
            generation: Generation.make(10),
            reminders: "stopped",
          }),
        ),
      ),
    ),
  );

  it.effect("acknowledges a store behind the expiry with no alert and no confirmation, leaving it Expired", () =>
    story(
      ...stoppedCase,
      ...toExpiry,
      Story.then(sam, expired("unresolved")),
      Story.call(CaseStore.erase, { through: AccountCase.ErasedThrough.make(8), mode: "unresolved" }),
      Story.succeed(CaseStore.erase, CaseErasureResult.cases.Behind.make({ version: 0 })),
      Story.then(sam),
      Story.state(sam, (state) => expect(state._tag).toBe("Expired")),
    ),
  );
});

describe("a stop sent while the case is open", () => {
  const submitted = [
    ProfileSaved.make({ profile }),
    TermsAccepted.make({ at: termsAt }),
    OnboardingSubmitted.make({ at: submittedAt }),
  ];

  const openCase = [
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
      AccountResolutionRequired.make({
        at: openedAt,
        attempt: AccountWriteOutcome.firstAttempt,
        reason: "missing-user",
      }),
    ),
  ];

  const eraseAndRestart = (generation: number) => [
    Story.call(CaseStore.erase, { through: AccountCase.ErasedThrough.make(8), mode: "unresolved" }),
    Story.succeed(CaseStore.erase, erased),
    Story.call(AccountCaseAlert.raise, { stage: "expired" }),
    Story.succeed(AccountCaseAlert.raise, undefined),
    Story.then(sam, CaseErased.make({ at: expiresAt, through: AccountCase.ErasedThrough.make(8) })),
    Story.clock("2026-11-27T09:00:00Z"),
    Story.when(StartOnboarding.make({ userId: sam.id })),
    Story.then(sam, OnboardingStarted.make({ at: at("2026-11-27T09:00:00Z") })),
    Story.state(sam, (state) =>
      expect(state).toStrictEqual(
        ClientOnboardingState.cases.NeedsProfile.make({
          startedAt: at("2026-11-27T09:00:00Z"),
          generation: Generation.make(generation),
          reminders: "stopped",
        }),
      ),
    ),
    Story.clock("2026-12-27T09:00:00Z"),
    Story.then(sam),
    Story.clock("2026-12-28T09:00:00Z"),
    Story.then(sam, Churned.make({ at: at("2026-12-28T09:00:00Z") })),
  ];

  it.effect("keeps a stop sent while Finishing through expiry, erase and restart, so no reminder falls due", () =>
    story(
      Story.given(sam, ...submitted),
      asSam,
      Story.clock("2026-10-27T10:00:01Z"),
      Story.when(StopReminders.make({ userId: sam.id })),
      Story.then(sam, RemindersStopped.make({ at: at("2026-10-27T10:00:01Z") })),
      Story.when(StopReminders.make({ userId: sam.id })),
      Story.then(sam),
      ...openCase,
      ...toExpiry,
      Story.then(sam, expired("unresolved")),
      ...eraseAndRestart(10),
    ),
  );

  it.effect("keeps a stop sent while Expired through erase and restart, so no reminder falls due", () =>
    story(
      Story.given(sam, OnboardingStarted.make({ at: termsAt }), ...submitted),
      ...openCase,
      ...toExpiry,
      Story.then(sam, expired("unresolved")),
      asSam,
      Story.when(StopReminders.make({ userId: sam.id })),
      Story.then(sam, RemindersStopped.make({ at: expiresAt })),
      Story.state(sam, (state) =>
        expect(state).toStrictEqual(
          ClientOnboardingState.cases.Expired.make({
            expiredAt: expiresAt,
            caseOpenedAt: openedAt,
            erasedThrough: AccountCase.ErasedThrough.make(8),
            reminders: "stopped",
          }),
        ),
      ),
      Story.when(StopReminders.make({ userId: sam.id })),
      Story.then(sam),
      ...eraseAndRestart(11),
    ),
  );
});

describe("ConfirmCaseErased", () => {
  it.effect("records nothing for any erase but the one the expired workflow names", () =>
    story(
      ...stoppedCase,
      Story.when(ConfirmCaseErased.make({ userId: sam.id, through: AccountCase.ErasedThrough.make(5) })),
      Story.then(sam),
      ...toExpiry,
      Story.then(sam, expired("unresolved")),
      Story.when(ConfirmCaseErased.make({ userId: sam.id, through: AccountCase.ErasedThrough.make(7) })),
      Story.then(sam),
      Story.state(sam, (state) => expect(state._tag).toBe("Expired")),
      Story.call(CaseStore.erase, { through: AccountCase.ErasedThrough.make(8) }),
      Story.succeed(CaseStore.erase, CaseErasureResult.cases.Behind.make({ version: 0 })),
      Story.when(ConfirmCaseErased.make({ userId: sam.id, through: AccountCase.ErasedThrough.make(8) })),
      Story.then(sam, CaseErased.make({ at: expiresAt, through: AccountCase.ErasedThrough.make(8) })),
      Story.when(ConfirmCaseErased.make({ userId: sam.id, through: AccountCase.ErasedThrough.make(8) })),
      Story.then(sam),
      Story.state(sam, (state) =>
        expect(state).toStrictEqual(ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" })),
      ),
    ),
  );
});

describe("CaseErasure on a resolved case", () => {
  const retry = AccountWriteOutcome.AccountResolutionRequestId.make("retry-1");

  it.effect("erases the history through the expiry event and keeps the completed profile, with no alert", () =>
    story(
      ...stoppedCase,
      Story.clock("2026-10-28T09:00:00Z"),
      Story.when(
        RetryAccountResolution.make({ userId: sam.id, attempt: AccountWriteOutcome.firstAttempt, requestId: retry }),
      ),
      Story.then(
        sam,
        AccountWriteRetried.make({
          at: at("2026-10-28T09:00:00Z"),
          attempt: AccountWriteOutcome.AccountWriteAttempt.make(2),
          requestId: retry,
        }),
      ),
      Story.call(AccountStatus.markOnboarded, { userId: samId }),
      Story.succeed(AccountStatus.markOnboarded, undefined),
      Story.then(sam, OnboardingCompleted.make({ at: at("2026-10-28T09:00:00Z") })),
      Story.clock(expiry),
      Story.then(sam, expired("resolved")),
      Story.call(CaseStore.erase, {
        userId: samId,
        through: AccountCase.ErasedThrough.make(8),
        openedSeq: opened,
        mode: "resolved",
      }),
      Story.succeed(CaseStore.erase, erased),
      Story.then(sam),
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
