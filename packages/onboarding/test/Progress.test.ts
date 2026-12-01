import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import type * as Types from "effect/Types";

import { describe, expect, it } from "@effect/vitest";

import { AccountWriteAbandoned } from "../src/Client/AbandonAccountResolution.command.ts";
import { TermsAccepted } from "../src/Client/AcceptTerms.command.ts";
import { AccountCase, AccountCaseSeq, ErasedThrough } from "../src/Client/AccountCase.ts";
import {
  AccountResolutionRequestId,
  AccountWriteOutcome,
  firstAttempt,
  nextAttempt,
} from "../src/Client/AccountWriteOutcome.ts";
import { Churned as ChurnedEvent } from "../src/Client/ChurnClient.command.ts";
import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { ClientOnboardingState, toProgress } from "../src/Client/ClientOnboardingState.ts";
import { OnboardingCompleted } from "../src/Client/CompleteOnboarding.command.ts";
import { CaseErased } from "../src/Client/ConfirmCaseErased.command.ts";
import { AccountDeletionRequested } from "../src/Client/DeleteAccount.command.ts";
import { AccountCaseExpired } from "../src/Client/ExpireAccountCase.command.ts";
import { WorkflowExpired } from "../src/Client/ExpireWorkflow.command.ts";
import { Generation } from "../src/Client/Generation.ts";
import { OnboardingResumed } from "../src/Client/OnboardingResumed.event.ts";
import { AccountWriteRechecked } from "../src/Client/RecheckAccountWrite.command.ts";
import { ReminderDue } from "../src/Client/RemindClient.command.ts";
import { AccountResolutionRequired } from "../src/Client/RequireAccountResolution.command.ts";
import { AccountWriteRetried } from "../src/Client/RetryAccountResolution.command.ts";
import { AccountCaseReviewDue } from "../src/Client/ReviewAccountCase.command.ts";
import { ProfileSaved } from "../src/Client/SaveProfile.command.ts";
import { OnboardingStarted } from "../src/Client/StartOnboarding.command.ts";
import { RemindersStopped } from "../src/Client/StopReminders.command.ts";
import { OnboardingSubmitted, SubmissionRepeated } from "../src/Client/Submit.command.ts";
import { dropsShownProfile, isErased } from "../src/Progress.ts";
import { UserId } from "../src/UserId.ts";

const at = DateTime.makeUnsafe("2026-10-27T10:00:05Z");

const profile = { displayName: "Sam", countryCode: "MT" } as const;

const samuel = { displayName: "Samuel", countryCode: "MT" } as const;

const generation = Generation.make(3);

const reminders = "active";

const openedSeq = AccountCaseSeq.make(4);

const accountCase = AccountCase.make({ openedAt: at, openedSeq });

const erasedThrough = ErasedThrough.make(9);

const requestId = AccountResolutionRequestId.make("request-1");

const { NotStarted, NeedsProfile, NeedsTerms, ReadyToSubmit, Finishing, Completed, Churned, Expired, Deleted } =
  ClientOnboardingState.cases;

const needsProfile = NeedsProfile.make({ startedAt: at, generation, reminders });

const needsTerms = NeedsTerms.make({ profile, generation, reminders });

const readyToSubmit = ReadyToSubmit.make({ profile, termsAcceptedAt: at, generation, reminders });

const finishingWith = (accountWrite: AccountWriteOutcome) =>
  Finishing.make({ profile, termsAcceptedAt: at, submittedAt: at, accountWrite, case: accountCase, reminders });

const everyAccountWrite = {
  Pending: AccountWriteOutcome.cases.Pending.make({ attempt: firstAttempt }),
  ResolutionRequired: AccountWriteOutcome.cases.ResolutionRequired.make({
    attempt: firstAttempt,
    reason: "missing-user",
    at,
  }),
  Abandoned: AccountWriteOutcome.cases.Abandoned.make({ attempt: firstAttempt, reason: "missing-user", at }),
} satisfies { readonly [T in AccountWriteOutcome["_tag"]]: Types.ExtractTag<AccountWriteOutcome, T> };

type Resume = Types.ExtractTag<ClientOnboardingState, "Churned">["resume"];

const everyResume = {
  NeedsProfile: needsProfile,
  NeedsTerms: needsTerms,
  ReadyToSubmit: readyToSubmit,
} satisfies { readonly [T in Resume["_tag"]]: Types.ExtractTag<Resume, T> };

type Tag = ClientOnboardingState["_tag"];

const everyCase = {
  NotStarted: [NotStarted.make({ reminders: "active" }), NotStarted.make({ reminders: "stopped" })],
  NeedsProfile: [needsProfile],
  NeedsTerms: [needsTerms],
  ReadyToSubmit: [readyToSubmit],
  Finishing: Array.map(Record.values(everyAccountWrite), finishingWith),
  Completed: [
    Completed.make({ profile, termsAcceptedAt: at, submittedAt: at, completedAt: at }),
    Completed.make({ profile, termsAcceptedAt: at, submittedAt: at, completedAt: at, case: accountCase }),
  ],
  Churned: Array.map(Record.values(everyResume), (resume: Resume) => Churned.make({ churnedAt: at, resume })),
  Expired: [Expired.make({ expiredAt: at, caseOpenedAt: at, erasedThrough, reminders: "stopped" })],
  Deleted: [Deleted.make({ requestedAt: at, erasedThrough })],
} satisfies { readonly [T in Tag]: ReadonlyArray<Types.ExtractTag<ClientOnboardingState, T>> };

const labelledCases = Array.flatMap(Record.toEntries(everyCase), ([tag, states]) =>
  Array.map(states, (state: ClientOnboardingState, index) => ({ label: `${tag}[${index}]`, state })),
);

const { evolve } = ClientOnboarding.definition;

const envelope = {
  id: UserId.make("u-sam"),
  stream: "ClientOnboarding/u-sam",
  seq: 9,
  at,
  commandId: "command-9",
  correlationId: "command-9",
};

type Transition = (state: ClientOnboardingState) => ClientOnboardingState;

const everyEvent = {
  OnboardingStarted: [(state) => evolve.OnboardingStarted(state, OnboardingStarted.make({ at }), envelope)],
  ProfileSaved: [
    (state) => evolve.ProfileSaved(state, ProfileSaved.make({ profile }), envelope),
    (state) => evolve.ProfileSaved(state, ProfileSaved.make({ profile: samuel }), envelope),
  ],
  TermsAccepted: [(state) => evolve.TermsAccepted(state, TermsAccepted.make({ at }), envelope)],
  OnboardingSubmitted: [(state) => evolve.OnboardingSubmitted(state, OnboardingSubmitted.make({ at }), envelope)],
  SubmissionRepeated: [
    (state) => evolve.SubmissionRepeated(state, SubmissionRepeated.make({ at, attempt: firstAttempt }), envelope),
  ],
  AccountWriteRechecked: [
    (state) => evolve.AccountWriteRechecked(state, AccountWriteRechecked.make({ at, attempt: firstAttempt }), envelope),
  ],
  AccountResolutionRequired: [
    (state) =>
      evolve.AccountResolutionRequired(
        state,
        AccountResolutionRequired.make({ at, attempt: firstAttempt, reason: "missing-user" }),
        envelope,
      ),
  ],
  AccountWriteRetried: [
    (state) =>
      evolve.AccountWriteRetried(
        state,
        AccountWriteRetried.make({ at, attempt: nextAttempt(firstAttempt), requestId }),
        envelope,
      ),
  ],
  AccountWriteAbandoned: [
    (state) =>
      evolve.AccountWriteAbandoned(
        state,
        AccountWriteAbandoned.make({ at, attempt: firstAttempt, requestId }),
        envelope,
      ),
  ],
  OnboardingCompleted: [(state) => evolve.OnboardingCompleted(state, OnboardingCompleted.make({ at }), envelope)],
  ReminderDue: [(state) => evolve.ReminderDue(state, ReminderDue.make({ stage: "12h", generation }), envelope)],
  Churned: [(state) => evolve.Churned(state, ChurnedEvent.make({ at }), envelope)],
  RemindersStopped: [(state) => evolve.RemindersStopped(state, RemindersStopped.make({ at }), envelope)],
  AccountCaseReviewDue: [
    (state) =>
      evolve.AccountCaseReviewDue(
        state,
        AccountCaseReviewDue.make({ stage: "review", openedSeq, openedAt: at }),
        envelope,
      ),
  ],
  AccountCaseExpired: [
    (state) =>
      evolve.AccountCaseExpired(
        state,
        AccountCaseExpired.make({ at, openedSeq, openedAt: at, outcome: "unresolved" }),
        envelope,
      ),
    (state) =>
      evolve.AccountCaseExpired(
        state,
        AccountCaseExpired.make({ at, openedSeq, openedAt: at, outcome: "resolved" }),
        envelope,
      ),
  ],
  CaseErased: [(state) => evolve.CaseErased(state, CaseErased.make({ at, through: erasedThrough }), envelope)],
  OnboardingResumed: [(state) => evolve.OnboardingResumed(state, OnboardingResumed.make({ at }), envelope)],
  AccountDeletionRequested: [
    (state) => evolve.AccountDeletionRequested(state, AccountDeletionRequested.make({ at }), envelope),
  ],
  WorkflowExpired: [(state) => evolve.WorkflowExpired(state, WorkflowExpired.make({ generation, at }), envelope)],
} satisfies { readonly [T in keyof typeof evolve]: ReadonlyArray<Transition> };

const everyTransition = Array.flatMap(Record.toEntries(everyEvent), ([event, transitions]) =>
  Array.flatMap(transitions, (transition: Transition, variant) =>
    Array.getSomes(
      Array.map(labelledCases, ({ label, state }) =>
        Option.map(Option.liftThrowable(transition)(state), (after) => ({
          event: `${event}[${variant}]`,
          label: `${event}[${variant}] from ${label}`,
          before: state,
          after,
        })),
      ),
    ),
  ),
);

describe("isErased", () => {
  it("holds for the progress of Expired and Deleted and of no other state", () => {
    const expired = Record.map(everyCase, (states) =>
      Array.map(states, (state: ClientOnboardingState) => isErased(toProgress(state))),
    );

    expect(expired).toStrictEqual({
      NotStarted: [false, false],
      NeedsProfile: [false],
      NeedsTerms: [false],
      ReadyToSubmit: [false],
      Finishing: [false, false, false],
      Completed: [false, false],
      Churned: [false, false, false],
      Expired: [true],
      Deleted: [true],
    });
  });
});

describe("dropsShownProfile", () => {
  it("holds across a transition only when an account case expires unresolved, a workflow expires or an account is deleted", () => {
    const applied = Array.dedupe(Array.map(everyTransition, ({ event }) => event));

    expect(applied).toStrictEqual(
      Array.flatMap(Record.toEntries(everyEvent), ([event, transitions]) =>
        Array.map(transitions, (_: Transition, variant) => `${event}[${variant}]`),
      ),
    );

    const dropping = Array.map(
      Array.filter(everyTransition, ({ before, after }) =>
        dropsShownProfile(toProgress(before).profile !== undefined, toProgress(after)),
      ),
      ({ label }) => label,
    );

    expect(dropping).toStrictEqual([
      "AccountCaseExpired[0] from NeedsTerms[0]",
      "AccountCaseExpired[0] from ReadyToSubmit[0]",
      "AccountCaseExpired[0] from Finishing[0]",
      "AccountCaseExpired[0] from Finishing[1]",
      "AccountCaseExpired[0] from Finishing[2]",
      "AccountCaseExpired[0] from Churned[1]",
      "AccountCaseExpired[0] from Churned[2]",
      "AccountDeletionRequested[0] from NeedsTerms[0]",
      "AccountDeletionRequested[0] from ReadyToSubmit[0]",
      "AccountDeletionRequested[0] from Finishing[0]",
      "AccountDeletionRequested[0] from Finishing[1]",
      "AccountDeletionRequested[0] from Finishing[2]",
      "AccountDeletionRequested[0] from Completed[0]",
      "AccountDeletionRequested[0] from Completed[1]",
      "AccountDeletionRequested[0] from Churned[1]",
      "AccountDeletionRequested[0] from Churned[2]",
      "WorkflowExpired[0] from NeedsTerms[0]",
      "WorkflowExpired[0] from ReadyToSubmit[0]",
      "WorkflowExpired[0] from Churned[1]",
      "WorkflowExpired[0] from Churned[2]",
    ]);
  });

  it("holds for no frame when no profile was shown", () => {
    const dropping = Array.filter(everyTransition, ({ after }) => dropsShownProfile(false, toProgress(after)));

    expect(dropping).toStrictEqual([]);
  });
});
