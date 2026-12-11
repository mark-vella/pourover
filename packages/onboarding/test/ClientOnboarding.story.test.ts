import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";

import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";

import type { Actor, ApplicationRole } from "@pourover/auth/Identity";

import { AccountStatus } from "../src/AccountStatus.external.ts";
import { AbandonAccountResolution, AccountWriteAbandoned } from "../src/Client/AbandonAccountResolution.command.ts";
import { AcceptTerms, TermsAccepted } from "../src/Client/AcceptTerms.command.ts";
import * as AccountCase from "../src/Client/AccountCase.ts";
import { AccountCaseAlert } from "../src/Client/AccountCaseAlert.external.ts";
import { AccountResolutionAuthority } from "../src/Client/AccountResolutionAuthority.context.ts";
import { AccountResolutionDisabled } from "../src/Client/AccountResolutionDisabled.rejection.ts";
import * as AccountWriteOutcome from "../src/Client/AccountWriteOutcome.ts";
import { CaseStore } from "../src/Client/CaseStore.external.ts";
import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { ClientOnboardingState } from "../src/Client/ClientOnboardingState.ts";
import { CompleteOnboarding, OnboardingCompleted } from "../src/Client/CompleteOnboarding.command.ts";
import { Generation } from "../src/Client/Generation.ts";
import { AccountWriteRechecked, RecheckAccountWrite } from "../src/Client/RecheckAccountWrite.command.ts";
import { ReminderMail } from "../src/Client/ReminderMail.external.ts";
import { ReminderOffsets } from "../src/Client/ReminderOffsets.ts";
import { AccountResolutionRequired, RequireAccountResolution } from "../src/Client/RequireAccountResolution.command.ts";
import { AccountWriteRetried, RetryAccountResolution } from "../src/Client/RetryAccountResolution.command.ts";
import { ProfileSaved, SaveProfile } from "../src/Client/SaveProfile.command.ts";
import { OnboardingStarted, StartOnboarding } from "../src/Client/StartOnboarding.command.ts";
import * as Submit from "../src/Client/Submit.command.ts";
import { CurrentActor } from "../src/CurrentActor.context.ts";
import { Onboarding, onboardingHandlers } from "../src/Onboarding.model.ts";
import { OnboardingForbidden } from "../src/OnboardingForbidden.rejection.ts";
import type { Profile } from "../src/Profile.ts";
import type { Progress } from "../src/Progress.ts";
import { StepNotAllowed } from "../src/StepNotAllowed.rejection.ts";
import { UserId } from "../src/UserId.ts";

const story = Story.make(Onboarding, {
  layer: onboardingHandlers("record", AccountCase.accountCaseTimings).pipe(Layer.provide(ReminderOffsets.layer)),
  stub: [AccountStatus, ReminderMail, AccountCaseAlert, CaseStore],
});

const sam = ClientOnboarding.ref("u-sam");

const actor = (userId: string, role: ApplicationRole): Actor => ({ userId, role, status: "created" });

const profile: Profile = { displayName: "Sam", countryCode: "MT" };

const renamed: Profile = { displayName: "Samuel", countryCode: "MT" };

const startedAt = DateTime.makeUnsafe("2026-10-27T08:30:00Z");

const termsAt = DateTime.makeUnsafe("2026-10-27T09:00:00Z");

const submittedAt = DateTime.makeUnsafe("2026-10-27T10:00:00Z");

const completedAt = DateTime.makeUnsafe("2026-10-27T10:01:30Z");

const asSam = Story.provide(CurrentActor, actor("u-sam", "client"));

const needsProfile = Story.given(sam, OnboardingStarted.make({ at: startedAt }));

const needsTerms = Story.given(sam, ProfileSaved.make({ profile }));

const readyToSubmit = Story.given(sam, ProfileSaved.make({ profile }), TermsAccepted.make({ at: termsAt }));

const finishing = Story.given(
  sam,
  ProfileSaved.make({ profile }),
  TermsAccepted.make({ at: termsAt }),
  Submit.OnboardingSubmitted.make({ at: submittedAt }),
);

const completed = Story.given(
  sam,
  ProfileSaved.make({ profile }),
  TermsAccepted.make({ at: termsAt }),
  Submit.OnboardingSubmitted.make({ at: submittedAt }),
  OnboardingCompleted.make({ at: completedAt }),
);

const accountUpdateLands = [
  Story.call(AccountStatus.markOnboarded, { userId: UserId.make("u-sam") }),
  Story.clock("2026-10-27T10:01:30Z"),
  Story.succeed(AccountStatus.markOnboarded, undefined),
  Story.then(sam, OnboardingCompleted.make({ at: completedAt })),
  Story.state(sam, (state) =>
    expect(state).toEqual(
      ClientOnboardingState.cases.Completed.make({ profile, termsAcceptedAt: termsAt, submittedAt, completedAt }),
    ),
  ),
];

describe("ClientOnboarding in NotStarted", () => {
  it.effect("refuses terms and submit, ignores completion, and saves the profile", () =>
    story(
      Story.clock("2026-10-27T09:00:00Z"),
      asSam,
      Story.when(AcceptTerms.make({ userId: sam.id })),
      Story.rejected(StepNotAllowed.make({ step: "terms", progress: { state: "not-started", next: ["profile"] } })),
      Story.when(Submit.Submit.make({ userId: sam.id })),
      Story.rejected(StepNotAllowed.make({ step: "submit", progress: { state: "not-started", next: ["profile"] } })),
      Story.when(CompleteOnboarding.make({ userId: sam.id, attempt: AccountWriteOutcome.firstAttempt })),
      Story.then(sam),
      Story.when(SaveProfile.make({ userId: sam.id, profile })),
      Story.then(sam, ProfileSaved.make({ profile })),
      Story.replied<Progress>({ state: "in-progress", profile, next: ["profile", "terms"] }),
    ),
  );
});

describe("ClientOnboarding StartOnboarding", () => {
  it.effect("records the start from NotStarted, then a repeated start records nothing", () =>
    story(
      Story.clock("2026-10-27T08:30:00Z"),
      asSam,
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.then(sam, OnboardingStarted.make({ at: startedAt })),
      Story.replied<Progress>({ state: "in-progress", next: ["profile"] }),
      Story.state(sam, (state) =>
        expect(state).toEqual(
          ClientOnboardingState.cases.NeedsProfile.make({
            startedAt,
            generation: Generation.make(1),
            reminders: "active",
          }),
        ),
      ),
      Story.clock("2026-10-27T08:45:00Z"),
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.then(sam),
      Story.replied<Progress>({ state: "in-progress", next: ["profile"] }),
      Story.state(sam, (state) =>
        expect(state).toEqual(
          ClientOnboardingState.cases.NeedsProfile.make({
            startedAt,
            generation: Generation.make(1),
            reminders: "active",
          }),
        ),
      ),
    ),
  );

  it.effect("records nothing in every state after the start, and replies the progress unchanged", () =>
    story(
      Story.clock("2026-10-27T11:00:00Z"),
      asSam,
      needsTerms,
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.then(sam),
      Story.replied<Progress>({ state: "in-progress", profile, next: ["profile", "terms"] }),
      Story.given(sam, TermsAccepted.make({ at: termsAt })),
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.then(sam),
      Story.replied<Progress>({ state: "in-progress", profile, termsAcceptedAt: termsAt, next: ["profile", "submit"] }),
      Story.given(sam, Submit.OnboardingSubmitted.make({ at: submittedAt })),
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.then(sam),
      Story.replied<Progress>({
        state: "finishing",
        profile,
        termsAcceptedAt: termsAt,
        submittedAt,
        accountWrite: "pending",
        next: ["submit"],
      }),
      Story.given(sam, OnboardingCompleted.make({ at: completedAt })),
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.then(sam),
      Story.replied<Progress>({ state: "completed", profile, termsAcceptedAt: termsAt, submittedAt, next: [] }),
      Story.state(sam, (state) =>
        expect(state).toEqual(
          ClientOnboardingState.cases.Completed.make({ profile, termsAcceptedAt: termsAt, submittedAt, completedAt }),
        ),
      ),
    ),
  );
});

describe("ClientOnboarding in NeedsProfile", () => {
  it.effect("refuses terms and submit, ignores completion and a recheck, and saves the profile", () =>
    story(
      needsProfile,
      Story.clock("2026-10-27T09:00:00Z"),
      asSam,
      Story.when(AcceptTerms.make({ userId: sam.id })),
      Story.rejected(StepNotAllowed.make({ step: "terms", progress: { state: "in-progress", next: ["profile"] } })),
      Story.when(Submit.Submit.make({ userId: sam.id })),
      Story.rejected(StepNotAllowed.make({ step: "submit", progress: { state: "in-progress", next: ["profile"] } })),
      Story.when(CompleteOnboarding.make({ userId: sam.id, attempt: AccountWriteOutcome.firstAttempt })),
      Story.then(sam),
      Story.when(RecheckAccountWrite.make({ userId: sam.id })),
      Story.then(sam),
      Story.when(SaveProfile.make({ userId: sam.id, profile })),
      Story.then(sam, ProfileSaved.make({ profile })),
      Story.replied<Progress>({ state: "in-progress", profile, next: ["profile", "terms"] }),
      Story.state(sam, (state) =>
        expect(state).toEqual(
          ClientOnboardingState.cases.NeedsTerms.make({ profile, generation: Generation.make(2), reminders: "active" }),
        ),
      ),
    ),
  );
});

describe("ClientOnboarding in NeedsTerms", () => {
  it.effect("refuses submit, ignores completion and an equal profile, saves a new one, and accepts terms", () =>
    story(
      needsTerms,
      Story.clock("2026-10-27T09:00:00Z"),
      asSam,
      Story.when(Submit.Submit.make({ userId: sam.id })),
      Story.rejected(
        StepNotAllowed.make({
          step: "submit",
          progress: { state: "in-progress", profile, next: ["profile", "terms"] },
        }),
      ),
      Story.when(CompleteOnboarding.make({ userId: sam.id, attempt: AccountWriteOutcome.firstAttempt })),
      Story.then(sam),
      Story.when(SaveProfile.make({ userId: sam.id, profile })),
      Story.then(sam),
      Story.replied<Progress>({ state: "in-progress", profile, next: ["profile", "terms"] }),
      Story.when(SaveProfile.make({ userId: sam.id, profile: renamed })),
      Story.then(sam, ProfileSaved.make({ profile: renamed })),
      Story.replied<Progress>({ state: "in-progress", profile: renamed, next: ["profile", "terms"] }),
      Story.when(AcceptTerms.make({ userId: sam.id })),
      Story.then(sam, TermsAccepted.make({ at: termsAt })),
      Story.replied<Progress>({
        state: "in-progress",
        profile: renamed,
        termsAcceptedAt: termsAt,
        next: ["profile", "submit"],
      }),
    ),
  );
});

describe("ClientOnboarding in ReadyToSubmit", () => {
  it.effect(
    "keeps the first terms, ignores completion, saves a new profile, then submit replies finishing and completes",
    () =>
      story(
        readyToSubmit,
        Story.clock("2026-10-27T10:00:00Z"),
        asSam,
        Story.when(AcceptTerms.make({ userId: sam.id })),
        Story.then(sam),
        Story.replied<Progress>({
          state: "in-progress",
          profile,
          termsAcceptedAt: termsAt,
          next: ["profile", "submit"],
        }),
        Story.when(CompleteOnboarding.make({ userId: sam.id, attempt: AccountWriteOutcome.firstAttempt })),
        Story.then(sam),
        Story.when(SaveProfile.make({ userId: sam.id, profile })),
        Story.then(sam),
        Story.when(SaveProfile.make({ userId: sam.id, profile: renamed })),
        Story.then(sam, ProfileSaved.make({ profile: renamed })),
        Story.replied<Progress>({
          state: "in-progress",
          profile: renamed,
          termsAcceptedAt: termsAt,
          next: ["profile", "submit"],
        }),
        Story.when(SaveProfile.make({ userId: sam.id, profile })),
        Story.then(sam, ProfileSaved.make({ profile })),
        Story.when(Submit.Submit.make({ userId: sam.id })),
        Story.then(sam, Submit.OnboardingSubmitted.make({ at: submittedAt })),
        Story.replied<Progress>({
          state: "finishing",
          profile,
          termsAcceptedAt: termsAt,
          submittedAt,
          accountWrite: "pending",
          next: ["submit"],
        }),
        Story.state(sam, (state) =>
          expect(state).toEqual(
            ClientOnboardingState.cases.Finishing.make({
              reminders: "active",
              profile,
              termsAcceptedAt: termsAt,
              submittedAt,
              accountWrite: AccountWriteOutcome.pendingFirstAttempt,
            }),
          ),
        ),
        ...accountUpdateLands,
      ),
  );
});

describe("ClientOnboarding in Finishing", () => {
  it.effect("refuses profile and terms, and a repeated submit asks for the account update again", () =>
    story(
      finishing,
      Story.clock("2026-10-27T10:01:00Z"),
      asSam,
      Story.when(SaveProfile.make({ userId: sam.id, profile: renamed })),
      Story.rejected(
        StepNotAllowed.make({
          step: "profile",
          progress: {
            state: "finishing",
            profile,
            termsAcceptedAt: termsAt,
            submittedAt,
            accountWrite: "pending",
            next: ["submit"],
          },
        }),
      ),
      Story.when(AcceptTerms.make({ userId: sam.id })),
      Story.rejected(
        StepNotAllowed.make({
          step: "terms",
          progress: {
            state: "finishing",
            profile,
            termsAcceptedAt: termsAt,
            submittedAt,
            accountWrite: "pending",
            next: ["submit"],
          },
        }),
      ),
      Story.when(Submit.Submit.make({ userId: sam.id })),
      Story.then(
        sam,
        Submit.SubmissionRepeated.make({
          at: DateTime.makeUnsafe("2026-10-27T10:01:00Z"),
          attempt: AccountWriteOutcome.firstAttempt,
        }),
      ),
      Story.replied<Progress>({
        state: "finishing",
        profile,
        termsAcceptedAt: termsAt,
        submittedAt,
        accountWrite: "pending",
        next: ["submit"],
      }),
      ...accountUpdateLands,
    ),
  );
});

describe("ClientOnboarding in Completed", () => {
  it.effect("refuses profile and terms, and ignores submit and completion", () =>
    story(
      completed,
      Story.clock("2026-10-27T11:00:00Z"),
      asSam,
      Story.when(SaveProfile.make({ userId: sam.id, profile: renamed })),
      Story.rejected(
        StepNotAllowed.make({
          step: "profile",
          progress: { state: "completed", profile, termsAcceptedAt: termsAt, submittedAt, next: [] },
        }),
      ),
      Story.when(AcceptTerms.make({ userId: sam.id })),
      Story.rejected(
        StepNotAllowed.make({
          step: "terms",
          progress: { state: "completed", profile, termsAcceptedAt: termsAt, submittedAt, next: [] },
        }),
      ),
      Story.when(Submit.Submit.make({ userId: sam.id })),
      Story.then(sam),
      Story.replied<Progress>({ state: "completed", profile, termsAcceptedAt: termsAt, submittedAt, next: [] }),
      Story.when(CompleteOnboarding.make({ userId: sam.id, attempt: AccountWriteOutcome.firstAttempt })),
      Story.then(sam),
    ),
  );
});

describe("ClientOnboarding authorization", () => {
  it.effect("refuses another client's commands before any state check and records nothing", () =>
    story(
      finishing,
      Story.provide(CurrentActor, actor("u-alex", "client")),
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.rejected(OnboardingForbidden.make({})),
      Story.when(SaveProfile.make({ userId: sam.id, profile: renamed })),
      Story.rejected(OnboardingForbidden.make({})),
      Story.when(AcceptTerms.make({ userId: sam.id })),
      Story.rejected(OnboardingForbidden.make({})),
      Story.when(Submit.Submit.make({ userId: sam.id })),
      Story.rejected(OnboardingForbidden.make({})),
      Story.then(sam),
    ),
  );

  it.effect("refuses another client on a workflow that has not started", () =>
    story(
      Story.provide(CurrentActor, actor("u-alex", "client")),
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.rejected(OnboardingForbidden.make({})),
      Story.when(SaveProfile.make({ userId: sam.id, profile })),
      Story.rejected(OnboardingForbidden.make({})),
      Story.when(AcceptTerms.make({ userId: sam.id })),
      Story.rejected(OnboardingForbidden.make({})),
      Story.when(Submit.Submit.make({ userId: sam.id })),
      Story.rejected(OnboardingForbidden.make({})),
      Story.then(sam),
    ),
  );

  it.effect("refuses a superadmin on their own user id and records nothing", () =>
    story(
      readyToSubmit,
      Story.provide(CurrentActor, actor("u-sam", "superadmin")),
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.rejected(OnboardingForbidden.make({})),
      Story.when(SaveProfile.make({ userId: sam.id, profile: renamed })),
      Story.rejected(OnboardingForbidden.make({})),
      Story.when(AcceptTerms.make({ userId: sam.id })),
      Story.rejected(OnboardingForbidden.make({})),
      Story.when(Submit.Submit.make({ userId: sam.id })),
      Story.rejected(OnboardingForbidden.make({})),
      Story.then(sam),
    ),
  );
});

describe("ClientOnboarding account-write recheck", () => {
  it.effect("records a recheck in Finishing, and the policy writes the account again and completes", () =>
    story(
      finishing,
      Story.clock("2026-10-27T10:03:00Z"),
      Story.when(RecheckAccountWrite.make({ userId: sam.id })),
      Story.then(
        sam,
        AccountWriteRechecked.make({
          at: DateTime.makeUnsafe("2026-10-27T10:03:00Z"),
          attempt: AccountWriteOutcome.firstAttempt,
        }),
      ),
      Story.state(sam, (state) =>
        expect(state).toEqual(
          ClientOnboardingState.cases.Finishing.make({
            reminders: "active",
            profile,
            termsAcceptedAt: termsAt,
            submittedAt,
            accountWrite: AccountWriteOutcome.pendingFirstAttempt,
          }),
        ),
      ),
      Story.call(AccountStatus.markOnboarded, { userId: UserId.make("u-sam") }),
      Story.succeed(AccountStatus.markOnboarded, undefined),
      Story.then(sam, OnboardingCompleted.make({ at: DateTime.makeUnsafe("2026-10-27T10:03:00Z") })),
    ),
  );

  it.effect("records nothing for a recheck in Completed", () =>
    story(
      completed,
      Story.clock("2026-10-27T11:00:00Z"),
      Story.when(RecheckAccountWrite.make({ userId: sam.id })),
      Story.then(sam),
    ),
  );

  it.effect("records nothing for a recheck before the submit", () =>
    story(
      Story.clock("2026-10-27T09:00:00Z"),
      Story.when(RecheckAccountWrite.make({ userId: sam.id })),
      Story.then(sam),
      needsTerms,
      Story.when(RecheckAccountWrite.make({ userId: sam.id })),
      Story.then(sam),
      Story.given(sam, TermsAccepted.make({ at: termsAt })),
      Story.when(RecheckAccountWrite.make({ userId: sam.id })),
      Story.then(sam),
      Story.state(sam, (state) =>
        expect(state).toEqual(
          ClientOnboardingState.cases.ReadyToSubmit.make({
            profile,
            termsAcceptedAt: termsAt,
            generation: Generation.make(2),
            reminders: "active",
          }),
        ),
      ),
    ),
  );
});

const secondAttempt = AccountWriteOutcome.AccountWriteAttempt.make(2);

const resolvedAt = DateTime.makeUnsafe("2026-10-27T10:00:05Z");

const decidedAt = DateTime.makeUnsafe("2026-10-28T09:00:00Z");

const failedAgainAt = DateTime.makeUnsafe("2026-10-28T09:00:05Z");

const retry = AccountWriteOutcome.AccountResolutionRequestId.make("retry-1");

const abandon = AccountWriteOutcome.AccountResolutionRequestId.make("abandon-1");

const missingUser = RequireAccountResolution.make({
  userId: sam.id,
  attempt: AccountWriteOutcome.firstAttempt,
  reason: "missing-user",
});

const resolutionRequired = Story.given(
  sam,
  ProfileSaved.make({ profile }),
  TermsAccepted.make({ at: termsAt }),
  Submit.OnboardingSubmitted.make({ at: submittedAt }),
  AccountResolutionRequired.make({ at: resolvedAt, attempt: AccountWriteOutcome.firstAttempt, reason: "missing-user" }),
);

const recording = Story.provide(AccountResolutionAuthority, "record");

const caseOf = (state: ClientOnboardingState) =>
  Predicate.isTagged(state, "Finishing") || Predicate.isTagged(state, "Completed") ? state.case : undefined;

const finishingWith = (accountWrite: AccountWriteOutcome.AccountWriteOutcome) =>
  ClientOnboardingState.cases.Finishing.make({
    reminders: "active",
    profile,
    termsAcceptedAt: termsAt,
    submittedAt,
    accountWrite,
  });

const openedCase = AccountCase.AccountCase.make({
  openedAt: resolvedAt,
  openedSeq: AccountCase.AccountCaseSeq.make(4),
});

const inCaseWith = (accountWrite: AccountWriteOutcome.AccountWriteOutcome) =>
  ClientOnboardingState.cases.Finishing.make({
    reminders: "active",
    profile,
    termsAcceptedAt: termsAt,
    submittedAt,
    accountWrite,
    case: openedCase,
  });

describe("ClientOnboarding account resolution", () => {
  it.effect("refuses every resolution command whose sender has no record authority, and records nothing", () =>
    story(
      finishing,
      Story.provide(AccountResolutionAuthority, "retry"),
      Story.when(missingUser),
      Story.rejected(AccountResolutionDisabled.make({})),
      Story.state(sam, (state) => expect(state).toEqual(finishingWith(AccountWriteOutcome.pendingFirstAttempt))),
    ),
  );

  it.effect("refuses to retry or abandon a retained resolution without record authority, and keeps it", () =>
    story(
      resolutionRequired,
      Story.provide(AccountResolutionAuthority, "retry"),
      Story.when(
        RetryAccountResolution.make({ userId: sam.id, attempt: AccountWriteOutcome.firstAttempt, requestId: retry }),
      ),
      Story.rejected(AccountResolutionDisabled.make({})),
      Story.when(
        AbandonAccountResolution.make({
          userId: sam.id,
          attempt: AccountWriteOutcome.firstAttempt,
          requestId: abandon,
        }),
      ),
      Story.rejected(AccountResolutionDisabled.make({})),
      Story.state(sam, (state) =>
        expect(state).toEqual(
          inCaseWith(
            AccountWriteOutcome.AccountWriteOutcome.cases.ResolutionRequired.make({
              attempt: AccountWriteOutcome.firstAttempt,
              reason: "missing-user",
              at: resolvedAt,
            }),
          ),
        ),
      ),
    ),
  );

  it.effect("records a confirmed unwritable account once, then records no recheck, submit or completion", () =>
    story(
      finishing,
      recording,
      Story.clock("2026-10-27T10:00:05Z"),
      Story.when(missingUser),
      Story.then(
        sam,
        AccountResolutionRequired.make({
          at: resolvedAt,
          attempt: AccountWriteOutcome.firstAttempt,
          reason: "missing-user",
        }),
      ),
      Story.when(missingUser),
      Story.then(sam),
      Story.when(RecheckAccountWrite.make({ userId: sam.id })),
      Story.then(sam),
      Story.when(CompleteOnboarding.make({ userId: sam.id, attempt: AccountWriteOutcome.firstAttempt })),
      Story.then(sam),
      asSam,
      Story.when(Submit.Submit.make({ userId: sam.id })),
      Story.then(sam),
      Story.replied<Progress>({
        state: "finishing",
        profile,
        termsAcceptedAt: termsAt,
        submittedAt,
        accountWrite: "resolution-required",
        next: [],
      }),
      Story.state(sam, (state) =>
        expect(state).toEqual(
          inCaseWith(
            AccountWriteOutcome.AccountWriteOutcome.cases.ResolutionRequired.make({
              attempt: AccountWriteOutcome.firstAttempt,
              reason: "missing-user",
              at: resolvedAt,
            }),
          ),
        ),
      ),
    ),
  );

  it.effect("opens the account case at the first permanent failure and keeps it across a retry and a second", () =>
    story(
      finishing,
      recording,
      Story.clock("2026-10-27T10:00:05Z"),
      Story.when(missingUser),
      Story.then(
        sam,
        AccountResolutionRequired.make({
          at: resolvedAt,
          attempt: AccountWriteOutcome.firstAttempt,
          reason: "missing-user",
        }),
      ),
      Story.clock("2026-10-28T09:00:00Z"),
      Story.when(
        RetryAccountResolution.make({ userId: sam.id, attempt: AccountWriteOutcome.firstAttempt, requestId: retry }),
      ),
      Story.then(sam, AccountWriteRetried.make({ at: decidedAt, attempt: secondAttempt, requestId: retry })),
      Story.call(AccountStatus.markOnboarded, { userId: UserId.make("u-sam") }),
      Story.clock("2026-10-28T09:00:05Z"),
      Story.when(
        RequireAccountResolution.make({ userId: sam.id, attempt: secondAttempt, reason: "disallowed-status" }),
      ),
      Story.then(
        sam,
        AccountResolutionRequired.make({ at: failedAgainAt, attempt: secondAttempt, reason: "disallowed-status" }),
      ),
      Story.state(sam, (state) =>
        expect({ case: caseOf(state), state }).toEqual({
          case: { openedAt: resolvedAt, openedSeq: 4 },
          state: ClientOnboardingState.cases.Finishing.make({
            reminders: "active",
            profile,
            termsAcceptedAt: termsAt,
            submittedAt,
            accountWrite: AccountWriteOutcome.AccountWriteOutcome.cases.ResolutionRequired.make({
              attempt: secondAttempt,
              reason: "disallowed-status",
              at: failedAgainAt,
            }),
            case: AccountCase.AccountCase.make({ openedAt: resolvedAt, openedSeq: AccountCase.AccountCaseSeq.make(4) }),
          }),
        }),
      ),
      Story.succeed(AccountStatus.markOnboarded, undefined),
      Story.then(sam),
    ),
  );

  it.effect("records no resolution for an attempt that is not the pending one", () =>
    story(
      finishing,
      recording,
      Story.when(
        RequireAccountResolution.make({ userId: sam.id, attempt: secondAttempt, reason: "disallowed-status" }),
      ),
      Story.then(sam),
      Story.state(sam, (state) => expect(state).toEqual(finishingWith(AccountWriteOutcome.pendingFirstAttempt))),
    ),
  );

  it.effect("retries as the next attempt, ignores the earlier attempt's completion, and completes on the write", () =>
    story(
      resolutionRequired,
      recording,
      Story.clock("2026-10-28T09:00:00Z"),
      Story.when(
        RetryAccountResolution.make({ userId: sam.id, attempt: AccountWriteOutcome.firstAttempt, requestId: retry }),
      ),
      Story.then(sam, AccountWriteRetried.make({ at: decidedAt, attempt: secondAttempt, requestId: retry })),
      Story.when(
        RetryAccountResolution.make({ userId: sam.id, attempt: AccountWriteOutcome.firstAttempt, requestId: retry }),
      ),
      Story.then(sam),
      Story.when(CompleteOnboarding.make({ userId: sam.id, attempt: AccountWriteOutcome.firstAttempt })),
      Story.then(sam),
      Story.when(missingUser),
      Story.then(sam),
      Story.state(sam, (state) =>
        expect(state).toEqual(
          inCaseWith(AccountWriteOutcome.AccountWriteOutcome.cases.Pending.make({ attempt: secondAttempt })),
        ),
      ),
      Story.call(AccountStatus.markOnboarded, { userId: UserId.make("u-sam") }),
      Story.succeed(AccountStatus.markOnboarded, undefined),
      Story.then(sam, OnboardingCompleted.make({ at: decidedAt })),
      Story.state(sam, (state) =>
        expect({ case: caseOf(state), state }).toEqual({
          case: { openedAt: resolvedAt, openedSeq: 4 },
          state: ClientOnboardingState.cases.Completed.make({
            profile,
            termsAcceptedAt: termsAt,
            submittedAt,
            completedAt: decidedAt,
            case: openedCase,
          }),
        }),
      ),
    ),
  );

  it.effect("keeps an abandoned account write, so no later retry, completion or submit records anything", () =>
    story(
      resolutionRequired,
      recording,
      Story.clock("2026-10-28T09:00:00Z"),
      Story.when(
        AbandonAccountResolution.make({
          userId: sam.id,
          attempt: AccountWriteOutcome.firstAttempt,
          requestId: abandon,
        }),
      ),
      Story.then(
        sam,
        AccountWriteAbandoned.make({ at: decidedAt, attempt: AccountWriteOutcome.firstAttempt, requestId: abandon }),
      ),
      Story.when(
        AbandonAccountResolution.make({
          userId: sam.id,
          attempt: AccountWriteOutcome.firstAttempt,
          requestId: abandon,
        }),
      ),
      Story.then(sam),
      Story.when(
        RetryAccountResolution.make({ userId: sam.id, attempt: AccountWriteOutcome.firstAttempt, requestId: retry }),
      ),
      Story.then(sam),
      Story.when(CompleteOnboarding.make({ userId: sam.id, attempt: AccountWriteOutcome.firstAttempt })),
      Story.then(sam),
      asSam,
      Story.when(Submit.Submit.make({ userId: sam.id })),
      Story.then(sam),
      Story.replied<Progress>({
        state: "finishing",
        profile,
        termsAcceptedAt: termsAt,
        submittedAt,
        accountWrite: "abandoned",
        next: [],
      }),
      Story.state(sam, (state) =>
        expect(state).toEqual(
          inCaseWith(
            AccountWriteOutcome.AccountWriteOutcome.cases.Abandoned.make({
              attempt: AccountWriteOutcome.firstAttempt,
              reason: "missing-user",
              at: decidedAt,
            }),
          ),
        ),
      ),
    ),
  );
});
