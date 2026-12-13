import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import type { AccountUnwritableReason } from "../AccountStatus.external.ts";
import { Profile } from "../Profile.ts";
import type { Step } from "../Progress.ts";
import { StepNotAllowed } from "../StepNotAllowed.rejection.ts";
import { UserId } from "../UserId.ts";
import { AbandonAccountResolution, AccountWriteAbandoned } from "./AbandonAccountResolution.command.ts";
import { AcceptTerms, TermsAccepted } from "./AcceptTerms.command.ts";
import * as AccountCase from "./AccountCase.ts";
import { AccountResolutionAuthority } from "./AccountResolutionAuthority.context.ts";
import { AccountResolutionDisabled } from "./AccountResolutionDisabled.rejection.ts";
import * as AccountWriteOutcome from "./AccountWriteOutcome.ts";
import { CaseReapplyAuthority } from "./CaseReapplyAuthority.context.ts";
import { CaseReapplyRefused } from "./CaseReapplyRefused.rejection.ts";
import { ChurnClient, Churned } from "./ChurnClient.command.ts";
import * as ClientOnboardingState from "./ClientOnboardingState.ts";
import { CompleteOnboarding, OnboardingCompleted } from "./CompleteOnboarding.command.ts";
import { CaseErased, ConfirmCaseErased } from "./ConfirmCaseErased.command.ts";
import { AccountDeletionRequested, DeleteAccount } from "./DeleteAccount.command.ts";
import { DeleteClientAccount } from "./DeleteClientAccount.command.ts";
import { DeleteRestoredAccount } from "./DeleteRestoredAccount.command.ts";
import { AccountCaseExpired, ExpireAccountCase } from "./ExpireAccountCase.command.ts";
import { ExpireRestoredCase } from "./ExpireRestoredCase.command.ts";
import { ExpireRestoredWorkflow } from "./ExpireRestoredWorkflow.command.ts";
import { ExpireWorkflow, WorkflowExpired } from "./ExpireWorkflow.command.ts";
import { type Generation, generationOf } from "./Generation.ts";
import { MaintenanceDeletionAuthority } from "./MaintenanceDeletionAuthority.context.ts";
import { MaintenanceDeletionRefused } from "./MaintenanceDeletionRefused.rejection.ts";
import { MaintenanceNotApplicable } from "./MaintenanceNotApplicable.rejection.ts";
import { MaintenanceTargetMissing } from "./MaintenanceTargetMissing.rejection.ts";
import { OnboardingResumed } from "./OnboardingResumed.event.ts";
import { ownWorkflow } from "./ownWorkflow.ts";
import { recentSignIn } from "./recentSignIn.ts";
import { AccountWriteRechecked, RecheckAccountWrite } from "./RecheckAccountWrite.command.ts";
import { RemindClient, ReminderDue } from "./RemindClient.command.ts";
import { AccountResolutionRequired, RequireAccountResolution } from "./RequireAccountResolution.command.ts";
import { MaintenanceDecision, ResolveAccountResolution } from "./ResolveAccountResolution.command.ts";
import { AccountWriteRetried, RetryAccountResolution } from "./RetryAccountResolution.command.ts";
import { AccountCaseReviewDue, ReviewAccountCase } from "./ReviewAccountCase.command.ts";
import { ProfileSaved, SaveProfile } from "./SaveProfile.command.ts";
import { OnboardingStarted, StartOnboarding } from "./StartOnboarding.command.ts";
import { RemindersStopped, StopReminders } from "./StopReminders.command.ts";
import * as Submit from "./Submit.command.ts";

type OnboardingState = ClientOnboardingState.ClientOnboardingState;

type Resumable = Exclude<OnboardingState, typeof ClientOnboardingState.ClientOnboardingState.cases.Churned.Type>;

type Incomplete = typeof ClientOnboardingState.ClientOnboardingState.cases.Churned.fields.resume.Type;

const sameProfile = Schema.toEquivalence(Profile);

const refuse = (step: Step, state: OnboardingState) =>
  StepNotAllowed.make({ step, progress: ClientOnboardingState.toProgress(state) });

const saveProfile = (saved: Profile, profile: Profile) =>
  Effect.succeed(sameProfile(saved, profile) ? [] : [ProfileSaved.make({ profile })]);

const resuming = <Event, Rejection>(
  state: OnboardingState,
  now: DateTime.Utc,
  decide: (state: Resumable) => Effect.Effect<ReadonlyArray<Event>, Rejection>,
): Effect.Effect<ReadonlyArray<Event | OnboardingResumed>, Rejection> =>
  Predicate.isTagged(state, "Churned")
    ? Effect.map(decide(state.resume), (events) => [OnboardingResumed.make({ at: now }), ...events])
    : decide(state);

const ofGeneration = (incomplete: Incomplete, generation: Generation) =>
  incomplete.generation === generation ? Option.some(incomplete) : Option.none();

const currentIncomplete = (state: OnboardingState, generation: Generation): Option.Option<Incomplete> =>
  Match.valueTags(state, {
    NotStarted: () => Option.none(),
    NeedsProfile: (incomplete) => ofGeneration(incomplete, generation),
    NeedsTerms: (incomplete) => ofGeneration(incomplete, generation),
    ReadyToSubmit: (incomplete) => ofGeneration(incomplete, generation),
    Finishing: () => Option.none(),
    Completed: () => Option.none(),
    Churned: () => Option.none(),
    Expired: () => Option.none(),
    Deleted: () => Option.none(),
  });

const wantsReminders = (state: OnboardingState) =>
  Match.valueTags(state, {
    NotStarted: (notStarted) => notStarted.reminders === "active",
    NeedsProfile: (needsProfile) => needsProfile.reminders === "active",
    NeedsTerms: (needsTerms) => needsTerms.reminders === "active",
    ReadyToSubmit: (ready) => ready.reminders === "active",
    Finishing: (finishing) => finishing.reminders === "active",
    Completed: () => false,
    Churned: (churned) => churned.resume.reminders === "active",
    Expired: (expired) => expired.reminders === "active",
    Deleted: () => false,
  });

const workflowGeneration = (state: OnboardingState): Option.Option<Generation> =>
  Match.valueTags(state, {
    NotStarted: () => Option.none(),
    NeedsProfile: (needsProfile) => Option.some(needsProfile.generation),
    NeedsTerms: (needsTerms) => Option.some(needsTerms.generation),
    ReadyToSubmit: (ready) => Option.some(ready.generation),
    Finishing: () => Option.none(),
    Completed: () => Option.none(),
    Churned: (churned) => Option.some(churned.resume.generation),
    Expired: () => Option.none(),
    Deleted: () => Option.none(),
  });

const restoredGeneration = (state: OnboardingState, through: AccountCase.ErasedThrough) =>
  Option.filter(workflowGeneration(state), (generation) => generation <= through);

/** Returns whether the workflow started a new incomplete generation strictly after the erased sequence `through`. */
export const startedAfter = (state: OnboardingState, through: AccountCase.ErasedThrough) =>
  Option.isSome(workflowGeneration(state)) && Option.isNone(restoredGeneration(state, through));

const isExpirable = (state: OnboardingState, generation: Generation) =>
  Option.contains(workflowGeneration(state), generation);

/** Returns whether the workflow is still incomplete in `generation` with reminders active. */
export const isRemindable = (state: OnboardingState, generation: Generation) =>
  Option.exists(currentIncomplete(state, generation), wantsReminders);

const holdsWorkflow = (state: OnboardingState) =>
  Match.valueTags(state, {
    NotStarted: () => false,
    NeedsProfile: () => true,
    NeedsTerms: () => true,
    ReadyToSubmit: () => true,
    Finishing: () => true,
    Completed: () => true,
    Churned: () => true,
    Expired: () => true,
    Deleted: () => true,
  });

const unresolvedReason = (
  state: OnboardingState,
  attempt: AccountWriteOutcome.AccountWriteAttempt,
): Option.Option<AccountUnwritableReason> =>
  Option.flatMap(ClientOnboardingState.accountWriteOf(state), (outcome) =>
    Predicate.isTagged(outcome, "ResolutionRequired") && outcome.attempt === attempt
      ? Option.some(outcome.reason)
      : Option.none(),
  );

const maintainableReason = (
  state: OnboardingState,
  attempt: AccountWriteOutcome.AccountWriteAttempt,
  now: DateTime.Utc,
) =>
  ClientOnboardingState.isPastExpiry(state, now, AccountCase.accountCaseTimings)
    ? Option.none()
    : unresolvedReason(state, attempt);

const ofCase = (accountCase: AccountCase.AccountCase | undefined, openedSeq: AccountCase.AccountCaseSeq) =>
  accountCase !== undefined && accountCase.openedSeq === openedSeq ? Option.some(accountCase) : Option.none();

const namedCase = (state: OnboardingState, openedSeq: AccountCase.AccountCaseSeq) =>
  Match.valueTags(state, {
    NotStarted: () => Option.none(),
    NeedsProfile: () => Option.none(),
    NeedsTerms: () => Option.none(),
    ReadyToSubmit: () => Option.none(),
    Finishing: (finishing) =>
      Option.map(ofCase(finishing.case, openedSeq), (accountCase) => ({ accountCase, outcome: "unresolved" as const })),
    Completed: (completed) =>
      Option.map(ofCase(completed.case, openedSeq), (accountCase) => ({ accountCase, outcome: "resolved" as const })),
    Churned: () => Option.none(),
    Expired: () => Option.none(),
    Deleted: () => Option.none(),
  });

/** Returns whether the account case opened at `openedSeq` is still open and unresolved. */
export const isReviewable = (state: OnboardingState, openedSeq: AccountCase.AccountCaseSeq) =>
  Option.exists(namedCase(state, openedSeq), (matched) => matched.outcome === "unresolved");

const predatesCase = (state: OnboardingState, openedSeq: AccountCase.AccountCaseSeq) =>
  Match.valueTags(state, {
    NotStarted: () => false,
    NeedsProfile: () => true,
    NeedsTerms: () => true,
    ReadyToSubmit: () => true,
    Finishing: (finishing) => Option.isNone(ofCase(finishing.case, openedSeq)),
    Completed: () => false,
    Churned: () => true,
    Expired: () => false,
    Deleted: () => false,
  });

/** Returns the expired workflow state when it is awaiting erasure confirmation through `through`. */
export const expiredThrough = (state: OnboardingState, through: AccountCase.ErasedThrough) =>
  Predicate.isTagged(state, "Expired") && state.erasedThrough === through ? Option.some(state) : Option.none();

const writesResolutions = Effect.serviceOption(AccountResolutionAuthority).pipe(
  Effect.flatMap((maybeAuthority) =>
    Option.contains(maybeAuthority, "record") ? Effect.void : AccountResolutionDisabled.make({}),
  ),
);

const reapplying = Effect.serviceOption(CaseReapplyAuthority).pipe(
  Effect.flatMap((maybeAuthority) => (Option.isSome(maybeAuthority) ? Effect.void : CaseReapplyRefused.make({}))),
);

const maintainsDeletion = Effect.serviceOption(MaintenanceDeletionAuthority).pipe(
  Effect.flatMap((maybeAuthority) =>
    Option.isSome(maybeAuthority) ? Effect.void : MaintenanceDeletionRefused.make({}),
  ),
);

const requestDeletion = (state: OnboardingState, now: DateTime.Utc) =>
  Predicate.isTagged(state, "Deleted") ? [] : [AccountDeletionRequested.make({ at: now })];

const cannotApply = (event: string, state: OnboardingState): never => {
  throw new Error(
    `ClientOnboarding cannot apply ${event} in state ${state._tag}; inspect the event log and aggregate decide/evolve handlers before replaying.`,
  );
};

const notDeleted = (state: OnboardingState): never => {
  throw new Error(
    `DeleteClientAccount must leave ClientOnboarding Deleted, not ${state._tag}; inspect the aggregate evolve handler for AccountDeletionRequested.`,
  );
};

const notOneTransition = (): never => {
  throw new Error(
    "ResolveAccountResolution must decide exactly one retry or abandonment; inspect the aggregate decide handler for ResolveAccountResolution.",
  );
};

/** Aggregate that owns a single client's onboarding workflow, keyed by user ID. */
export class ClientOnboarding extends Domain.Aggregate(
  "ClientOnboarding",
  {
    id: UserId,
    state: ClientOnboardingState.ClientOnboardingState,
    initial: ClientOnboardingState.ClientOnboardingState.cases.NotStarted.make({ reminders: "active" }),
    commands: [
      StartOnboarding,
      SaveProfile,
      AcceptTerms,
      Submit.Submit,
      StopReminders,
      DeleteAccount,
      DeleteClientAccount,
      CompleteOnboarding,
      RecheckAccountWrite,
      RequireAccountResolution,
      RetryAccountResolution,
      AbandonAccountResolution,
      ResolveAccountResolution,
      RemindClient,
      ChurnClient,
      ExpireWorkflow,
      ReviewAccountCase,
      ExpireAccountCase,
      ExpireRestoredCase,
      ExpireRestoredWorkflow,
      DeleteRestoredAccount,
      ConfirmCaseErased,
    ],
    keyOf: (command) => command.userId,
    decide: {
      StartOnboarding: Effect.fn(function* (state, _command, context) {
        yield* ownWorkflow(context.id);

        return yield* resuming(state, context.now, (current) =>
          Effect.succeed(
            Match.valueTags(current, {
              NotStarted: () => [OnboardingStarted.make({ at: context.now })],
              NeedsProfile: () => [],
              NeedsTerms: () => [],
              ReadyToSubmit: () => [],
              Finishing: () => [],
              Completed: () => [],
              Expired: () => [],
              Deleted: () => [],
            }),
          ),
        );
      }),
      SaveProfile: Effect.fn(function* (state, command, context) {
        yield* ownWorkflow(context.id);

        return yield* resuming(state, context.now, (current) =>
          Match.valueTags(current, {
            NotStarted: () => Effect.succeed([ProfileSaved.make({ profile: command.profile })]),
            NeedsProfile: () => Effect.succeed([ProfileSaved.make({ profile: command.profile })]),
            NeedsTerms: (needsTerms) => saveProfile(needsTerms.profile, command.profile),
            ReadyToSubmit: (ready) => saveProfile(ready.profile, command.profile),
            Finishing: () => refuse("profile", state),
            Completed: () => refuse("profile", state),
            Expired: () => refuse("profile", state),
            Deleted: () => refuse("profile", state),
          }),
        );
      }),
      AcceptTerms: Effect.fn(function* (state, _command, context) {
        yield* ownWorkflow(context.id);

        return yield* resuming(state, context.now, (current) =>
          Match.valueTags(current, {
            NotStarted: () => refuse("terms", state),
            NeedsProfile: () => refuse("terms", state),
            NeedsTerms: () => Effect.succeed([TermsAccepted.make({ at: context.now })]),
            ReadyToSubmit: () => Effect.succeed([]),
            Finishing: () => refuse("terms", state),
            Completed: () => refuse("terms", state),
            Expired: () => refuse("terms", state),
            Deleted: () => refuse("terms", state),
          }),
        );
      }),
      Submit: Effect.fn(function* (state, _command, context) {
        yield* ownWorkflow(context.id);

        return yield* resuming<Submit.OnboardingSubmitted | Submit.SubmissionRepeated, StepNotAllowed>(
          state,
          context.now,
          (current) =>
            Match.valueTags(current, {
              NotStarted: () => refuse("submit", state),
              NeedsProfile: () => refuse("submit", state),
              NeedsTerms: () => refuse("submit", state),
              ReadyToSubmit: () => Effect.succeed([Submit.OnboardingSubmitted.make({ at: context.now })]),
              Finishing: (finishing) =>
                Effect.succeed(
                  Predicate.isTagged(finishing.accountWrite, "Pending")
                    ? [Submit.SubmissionRepeated.make({ at: context.now, attempt: finishing.accountWrite.attempt })]
                    : [],
                ),
              Completed: () => Effect.succeed([]),
              Expired: () => refuse("submit", state),
              Deleted: () => refuse("submit", state),
            }),
        );
      }),
      StopReminders: Effect.fn(function* (state, _command, context) {
        yield* ownWorkflow(context.id);

        return wantsReminders(state) ? [RemindersStopped.make({ at: context.now })] : [];
      }),
      DeleteAccount: Effect.fn(function* (state, _command, context) {
        yield* ownWorkflow(context.id);

        if (Predicate.isTagged(state, "Deleted")) {
          return [];
        }

        yield* recentSignIn(context.now);

        return requestDeletion(state, context.now);
      }),
      DeleteClientAccount: Effect.fn(function* (state, _command, context) {
        yield* maintainsDeletion;

        return requestDeletion(state, context.now);
      }),
      CompleteOnboarding: (state, command, context) =>
        ClientOnboardingState.isPendingAttempt(state, command.attempt)
          ? [OnboardingCompleted.make({ at: context.now })]
          : [],
      RecheckAccountWrite: (state, _command, context) =>
        Option.match(ClientOnboardingState.pendingAttempt(state), {
          onNone: () => [],
          onSome: (attempt) => [AccountWriteRechecked.make({ at: context.now, attempt })],
        }),
      RequireAccountResolution: Effect.fn(function* (state, command, context) {
        yield* writesResolutions;

        return ClientOnboardingState.isPendingAttempt(state, command.attempt)
          ? [AccountResolutionRequired.make({ at: context.now, attempt: command.attempt, reason: command.reason })]
          : [];
      }),
      RetryAccountResolution: Effect.fn(function* (state, command, context) {
        yield* writesResolutions;

        return Option.isSome(maintainableReason(state, command.attempt, context.now))
          ? [
              AccountWriteRetried.make({
                at: context.now,
                attempt: AccountWriteOutcome.nextAttempt(command.attempt),
                requestId: command.requestId,
              }),
            ]
          : [];
      }),
      AbandonAccountResolution: Effect.fn(function* (state, command, context) {
        yield* writesResolutions;

        return Option.isSome(maintainableReason(state, command.attempt, context.now))
          ? [
              AccountWriteAbandoned.make({
                at: context.now,
                attempt: command.attempt,
                requestId: command.requestId,
              }),
            ]
          : [];
      }),
      ResolveAccountResolution: Effect.fn(function* (state, command, context) {
        yield* writesResolutions;

        if (!holdsWorkflow(state)) {
          return yield* MaintenanceTargetMissing.make({});
        }

        if (Option.isNone(maintainableReason(state, command.attempt, context.now))) {
          return yield* MaintenanceNotApplicable.make({});
        }

        return Match.value(command.action).pipe(
          Match.when("retry", () => [
            AccountWriteRetried.make({
              at: context.now,
              attempt: AccountWriteOutcome.nextAttempt(command.attempt),
              requestId: command.requestId,
            }),
          ]),
          Match.when("abandon", () => [
            AccountWriteAbandoned.make({
              at: context.now,
              attempt: command.attempt,
              requestId: command.requestId,
            }),
          ]),
          Match.exhaustive,
        );
      }),
      RemindClient: (state, command) =>
        isRemindable(state, command.generation)
          ? [ReminderDue.make({ stage: command.stage, generation: command.generation })]
          : [],
      ChurnClient: (state, command, context) =>
        Option.isSome(currentIncomplete(state, command.generation)) ? [Churned.make({ at: context.now })] : [],
      ExpireWorkflow: (state, command, context) =>
        isExpirable(state, command.generation)
          ? [WorkflowExpired.make({ generation: command.generation, at: context.now })]
          : [],
      ReviewAccountCase: (state, command) =>
        Option.match(namedCase(state, command.openedSeq), {
          onNone: () => [],
          onSome: (matched) =>
            matched.outcome === "unresolved"
              ? [
                  AccountCaseReviewDue.make({
                    stage: command.stage,
                    openedSeq: command.openedSeq,
                    openedAt: matched.accountCase.openedAt,
                  }),
                ]
              : [],
        }),
      ExpireAccountCase: (state, command, context) =>
        Option.match(namedCase(state, command.openedSeq), {
          onNone: () => [],
          onSome: (matched) => [
            AccountCaseExpired.make({
              at: context.now,
              openedSeq: command.openedSeq,
              openedAt: matched.accountCase.openedAt,
              outcome: matched.outcome,
            }),
          ],
        }),
      ExpireRestoredCase: Effect.fn(function* (state, command, context) {
        yield* reapplying;

        return predatesCase(state, command.openedSeq)
          ? [
              AccountCaseExpired.make({
                at: context.now,
                openedSeq: command.openedSeq,
                openedAt: command.openedAt,
                outcome: "unresolved",
              }),
            ]
          : [];
      }),
      ExpireRestoredWorkflow: Effect.fn(function* (state, command, context) {
        yield* reapplying;

        return Option.match(restoredGeneration(state, command.through), {
          onNone: () => [],
          onSome: (generation) => [WorkflowExpired.make({ generation, at: context.now })],
        });
      }),
      DeleteRestoredAccount: Effect.fn(function* (state, command) {
        yield* reapplying;

        return requestDeletion(state, command.requestedAt);
      }),
      ConfirmCaseErased: (state, command, context) =>
        Option.isSome(expiredThrough(state, command.through))
          ? [CaseErased.make({ at: context.now, through: command.through })]
          : [],
    },
    evolve: {
      OnboardingStarted: (state, event, envelope) =>
        Match.valueTags(state, {
          NotStarted: (notStarted) =>
            ClientOnboardingState.ClientOnboardingState.cases.NeedsProfile.make({
              startedAt: event.at,
              generation: generationOf(envelope),
              reminders: notStarted.reminders,
            }),
          NeedsProfile: () => cannotApply("OnboardingStarted", state),
          NeedsTerms: () => cannotApply("OnboardingStarted", state),
          ReadyToSubmit: () => cannotApply("OnboardingStarted", state),
          Finishing: () => cannotApply("OnboardingStarted", state),
          Completed: () => cannotApply("OnboardingStarted", state),
          Churned: () => cannotApply("OnboardingStarted", state),
          Expired: () => cannotApply("OnboardingStarted", state),
          Deleted: () => cannotApply("OnboardingStarted", state),
        }),
      ProfileSaved: (state, event, envelope) =>
        Match.valueTags(state, {
          NotStarted: (notStarted) =>
            ClientOnboardingState.ClientOnboardingState.cases.NeedsTerms.make({
              profile: event.profile,
              generation: generationOf(envelope),
              reminders: notStarted.reminders,
            }),
          NeedsProfile: (needsProfile) =>
            ClientOnboardingState.ClientOnboardingState.cases.NeedsTerms.make({
              profile: event.profile,
              generation: generationOf(envelope),
              reminders: needsProfile.reminders,
            }),
          NeedsTerms: (needsTerms) =>
            ClientOnboardingState.ClientOnboardingState.cases.NeedsTerms.make({
              profile: event.profile,
              generation: generationOf(envelope),
              reminders: needsTerms.reminders,
            }),
          ReadyToSubmit: (ready) =>
            ClientOnboardingState.ClientOnboardingState.cases.ReadyToSubmit.make({
              ...ready,
              profile: event.profile,
              generation: generationOf(envelope),
            }),
          Finishing: () => cannotApply("ProfileSaved", state),
          Completed: () => cannotApply("ProfileSaved", state),
          Churned: () => cannotApply("ProfileSaved", state),
          Expired: () => cannotApply("ProfileSaved", state),
          Deleted: () => cannotApply("ProfileSaved", state),
        }),
      TermsAccepted: (state, event, envelope) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("TermsAccepted", state),
          NeedsProfile: () => cannotApply("TermsAccepted", state),
          NeedsTerms: (needsTerms) =>
            ClientOnboardingState.ClientOnboardingState.cases.ReadyToSubmit.make({
              profile: needsTerms.profile,
              termsAcceptedAt: event.at,
              generation: generationOf(envelope),
              reminders: needsTerms.reminders,
            }),
          ReadyToSubmit: () => cannotApply("TermsAccepted", state),
          Finishing: () => cannotApply("TermsAccepted", state),
          Completed: () => cannotApply("TermsAccepted", state),
          Churned: () => cannotApply("TermsAccepted", state),
          Expired: () => cannotApply("TermsAccepted", state),
          Deleted: () => cannotApply("TermsAccepted", state),
        }),
      OnboardingSubmitted: (state, event) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("OnboardingSubmitted", state),
          NeedsProfile: () => cannotApply("OnboardingSubmitted", state),
          NeedsTerms: () => cannotApply("OnboardingSubmitted", state),
          ReadyToSubmit: (ready) =>
            ClientOnboardingState.ClientOnboardingState.cases.Finishing.make({
              profile: ready.profile,
              termsAcceptedAt: ready.termsAcceptedAt,
              submittedAt: event.at,
              accountWrite: AccountWriteOutcome.pendingFirstAttempt,
              reminders: ready.reminders,
            }),
          Finishing: () => cannotApply("OnboardingSubmitted", state),
          Completed: () => cannotApply("OnboardingSubmitted", state),
          Churned: () => cannotApply("OnboardingSubmitted", state),
          Expired: () => cannotApply("OnboardingSubmitted", state),
          Deleted: () => cannotApply("OnboardingSubmitted", state),
        }),
      SubmissionRepeated: (state) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("SubmissionRepeated", state),
          NeedsProfile: () => cannotApply("SubmissionRepeated", state),
          NeedsTerms: () => cannotApply("SubmissionRepeated", state),
          ReadyToSubmit: () => cannotApply("SubmissionRepeated", state),
          Finishing: (finishing) => finishing,
          Completed: () => cannotApply("SubmissionRepeated", state),
          Churned: () => cannotApply("SubmissionRepeated", state),
          Expired: () => cannotApply("SubmissionRepeated", state),
          Deleted: () => cannotApply("SubmissionRepeated", state),
        }),
      AccountWriteRechecked: (state) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("AccountWriteRechecked", state),
          NeedsProfile: () => cannotApply("AccountWriteRechecked", state),
          NeedsTerms: () => cannotApply("AccountWriteRechecked", state),
          ReadyToSubmit: () => cannotApply("AccountWriteRechecked", state),
          Finishing: (finishing) => finishing,
          Completed: () => cannotApply("AccountWriteRechecked", state),
          Churned: () => cannotApply("AccountWriteRechecked", state),
          Expired: () => cannotApply("AccountWriteRechecked", state),
          Deleted: () => cannotApply("AccountWriteRechecked", state),
        }),
      AccountResolutionRequired: (state, event, envelope) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("AccountResolutionRequired", state),
          NeedsProfile: () => cannotApply("AccountResolutionRequired", state),
          NeedsTerms: () => cannotApply("AccountResolutionRequired", state),
          ReadyToSubmit: () => cannotApply("AccountResolutionRequired", state),
          Finishing: (finishing) =>
            ClientOnboardingState.ClientOnboardingState.cases.Finishing.make({
              ...finishing,
              accountWrite: AccountWriteOutcome.AccountWriteOutcome.cases.ResolutionRequired.make({
                attempt: event.attempt,
                reason: event.reason,
                at: event.at,
              }),
              case: finishing.case ?? AccountCase.openAccountCase(event.at, envelope),
            }),
          Completed: () => cannotApply("AccountResolutionRequired", state),
          Churned: () => cannotApply("AccountResolutionRequired", state),
          Expired: () => cannotApply("AccountResolutionRequired", state),
          Deleted: () => cannotApply("AccountResolutionRequired", state),
        }),
      AccountWriteRetried: (state, event) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("AccountWriteRetried", state),
          NeedsProfile: () => cannotApply("AccountWriteRetried", state),
          NeedsTerms: () => cannotApply("AccountWriteRetried", state),
          ReadyToSubmit: () => cannotApply("AccountWriteRetried", state),
          Finishing: (finishing) =>
            ClientOnboardingState.ClientOnboardingState.cases.Finishing.make({
              ...finishing,
              accountWrite: AccountWriteOutcome.AccountWriteOutcome.cases.Pending.make({ attempt: event.attempt }),
            }),
          Completed: () => cannotApply("AccountWriteRetried", state),
          Churned: () => cannotApply("AccountWriteRetried", state),
          Expired: () => cannotApply("AccountWriteRetried", state),
          Deleted: () => cannotApply("AccountWriteRetried", state),
        }),
      AccountWriteAbandoned: (state, event) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("AccountWriteAbandoned", state),
          NeedsProfile: () => cannotApply("AccountWriteAbandoned", state),
          NeedsTerms: () => cannotApply("AccountWriteAbandoned", state),
          ReadyToSubmit: () => cannotApply("AccountWriteAbandoned", state),
          Finishing: (finishing) =>
            Option.match(unresolvedReason(finishing, event.attempt), {
              onNone: () => cannotApply("AccountWriteAbandoned", state),
              onSome: (reason) =>
                ClientOnboardingState.ClientOnboardingState.cases.Finishing.make({
                  ...finishing,
                  accountWrite: AccountWriteOutcome.AccountWriteOutcome.cases.Abandoned.make({
                    attempt: event.attempt,
                    reason,
                    at: event.at,
                  }),
                }),
            }),
          Completed: () => cannotApply("AccountWriteAbandoned", state),
          Churned: () => cannotApply("AccountWriteAbandoned", state),
          Expired: () => cannotApply("AccountWriteAbandoned", state),
          Deleted: () => cannotApply("AccountWriteAbandoned", state),
        }),
      OnboardingCompleted: (state, event) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("OnboardingCompleted", state),
          NeedsProfile: () => cannotApply("OnboardingCompleted", state),
          NeedsTerms: () => cannotApply("OnboardingCompleted", state),
          ReadyToSubmit: () => cannotApply("OnboardingCompleted", state),
          Finishing: (finishing) => {
            const { _tag, accountWrite: _accountWrite, reminders: _reminders, ...finished } = finishing;

            return ClientOnboardingState.ClientOnboardingState.cases.Completed.make({
              ...finished,
              completedAt: event.at,
            });
          },
          Completed: () => cannotApply("OnboardingCompleted", state),
          Churned: () => cannotApply("OnboardingCompleted", state),
          Expired: () => cannotApply("OnboardingCompleted", state),
          Deleted: () => cannotApply("OnboardingCompleted", state),
        }),
      ReminderDue: (state) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("ReminderDue", state),
          NeedsProfile: (incomplete) => incomplete,
          NeedsTerms: (incomplete) => incomplete,
          ReadyToSubmit: (incomplete) => incomplete,
          Finishing: () => cannotApply("ReminderDue", state),
          Completed: () => cannotApply("ReminderDue", state),
          Churned: () => cannotApply("ReminderDue", state),
          Expired: () => cannotApply("ReminderDue", state),
          Deleted: () => cannotApply("ReminderDue", state),
        }),
      Churned: (state, event) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("Churned", state),
          NeedsProfile: (resume) =>
            ClientOnboardingState.ClientOnboardingState.cases.Churned.make({ churnedAt: event.at, resume }),
          NeedsTerms: (resume) =>
            ClientOnboardingState.ClientOnboardingState.cases.Churned.make({ churnedAt: event.at, resume }),
          ReadyToSubmit: (resume) =>
            ClientOnboardingState.ClientOnboardingState.cases.Churned.make({ churnedAt: event.at, resume }),
          Finishing: () => cannotApply("Churned", state),
          Completed: () => cannotApply("Churned", state),
          Churned: () => cannotApply("Churned", state),
          Expired: () => cannotApply("Churned", state),
          Deleted: () => cannotApply("Churned", state),
        }),
      RemindersStopped: (state) =>
        Match.valueTags(state, {
          NotStarted: (notStarted) => ({ ...notStarted, reminders: "stopped" as const }),
          NeedsProfile: (incomplete) => ({ ...incomplete, reminders: "stopped" as const }),
          NeedsTerms: (incomplete) => ({ ...incomplete, reminders: "stopped" as const }),
          ReadyToSubmit: (incomplete) => ({ ...incomplete, reminders: "stopped" as const }),
          Finishing: (finishing) => ({ ...finishing, reminders: "stopped" as const }),
          Completed: () => cannotApply("RemindersStopped", state),
          Churned: (churned) => ({ ...churned, resume: { ...churned.resume, reminders: "stopped" as const } }),
          Expired: (expired) => ({ ...expired, reminders: "stopped" as const }),
          Deleted: () => cannotApply("RemindersStopped", state),
        }),
      AccountCaseReviewDue: (state) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("AccountCaseReviewDue", state),
          NeedsProfile: () => cannotApply("AccountCaseReviewDue", state),
          NeedsTerms: () => cannotApply("AccountCaseReviewDue", state),
          ReadyToSubmit: () => cannotApply("AccountCaseReviewDue", state),
          Finishing: (finishing) => finishing,
          Completed: () => cannotApply("AccountCaseReviewDue", state),
          Churned: () => cannotApply("AccountCaseReviewDue", state),
          Expired: () => cannotApply("AccountCaseReviewDue", state),
          Deleted: () => cannotApply("AccountCaseReviewDue", state),
        }),
      AccountCaseExpired: (state, event, envelope) => {
        const expire = (reminders: ClientOnboardingState.ReminderPreference) =>
          event.outcome === "unresolved"
            ? ClientOnboardingState.ClientOnboardingState.cases.Expired.make({
                expiredAt: event.at,
                caseOpenedAt: event.openedAt,
                erasedThrough: AccountCase.erasedThroughOf(envelope),
                reminders,
              })
            : cannotApply("AccountCaseExpired", state);

        return Match.valueTags(state, {
          NotStarted: () => cannotApply("AccountCaseExpired", state),
          NeedsProfile: (needsProfile) => expire(needsProfile.reminders),
          NeedsTerms: (needsTerms) => expire(needsTerms.reminders),
          ReadyToSubmit: (ready) => expire(ready.reminders),
          Finishing: (finishing) => expire(finishing.reminders),
          Completed: (completedState) => {
            const { _tag, case: _case, ...completed } = completedState;

            return event.outcome === "resolved"
              ? ClientOnboardingState.ClientOnboardingState.cases.Completed.make(completed)
              : cannotApply("AccountCaseExpired", state);
          },
          Churned: (churned) => expire(churned.resume.reminders),
          Expired: () => cannotApply("AccountCaseExpired", state),
          Deleted: () => cannotApply("AccountCaseExpired", state),
        });
      },
      CaseErased: (state, event) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("CaseErased", state),
          NeedsProfile: () => cannotApply("CaseErased", state),
          NeedsTerms: () => cannotApply("CaseErased", state),
          ReadyToSubmit: () => cannotApply("CaseErased", state),
          Finishing: () => cannotApply("CaseErased", state),
          Completed: () => cannotApply("CaseErased", state),
          Churned: () => cannotApply("CaseErased", state),
          Expired: (expired) =>
            expired.erasedThrough === event.through
              ? ClientOnboardingState.ClientOnboardingState.cases.NotStarted.make({ reminders: expired.reminders })
              : cannotApply("CaseErased", state),
          Deleted: () => cannotApply("CaseErased", state),
        }),
      OnboardingResumed: (state, _event, envelope) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("OnboardingResumed", state),
          NeedsProfile: () => cannotApply("OnboardingResumed", state),
          NeedsTerms: () => cannotApply("OnboardingResumed", state),
          ReadyToSubmit: () => cannotApply("OnboardingResumed", state),
          Finishing: () => cannotApply("OnboardingResumed", state),
          Completed: () => cannotApply("OnboardingResumed", state),
          Churned: (churned) => ({ ...churned.resume, generation: generationOf(envelope) }),
          Expired: () => cannotApply("OnboardingResumed", state),
          Deleted: () => cannotApply("OnboardingResumed", state),
        }),
      AccountDeletionRequested: (_state, event, envelope) =>
        ClientOnboardingState.ClientOnboardingState.cases.Deleted.make({
          requestedAt: event.at,
          erasedThrough: AccountCase.erasedThroughOf(envelope),
        }),
      WorkflowExpired: (state) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("WorkflowExpired", state),
          NeedsProfile: (needsProfile) =>
            ClientOnboardingState.ClientOnboardingState.cases.NotStarted.make({ reminders: needsProfile.reminders }),
          NeedsTerms: (needsTerms) =>
            ClientOnboardingState.ClientOnboardingState.cases.NotStarted.make({ reminders: needsTerms.reminders }),
          ReadyToSubmit: (ready) =>
            ClientOnboardingState.ClientOnboardingState.cases.NotStarted.make({ reminders: ready.reminders }),
          Finishing: () => cannotApply("WorkflowExpired", state),
          Completed: () => cannotApply("WorkflowExpired", state),
          Churned: (churned) =>
            ClientOnboardingState.ClientOnboardingState.cases.NotStarted.make({ reminders: churned.resume.reminders }),
          Expired: () => cannotApply("WorkflowExpired", state),
          Deleted: () => cannotApply("WorkflowExpired", state),
        }),
    },
    reply: {
      StartOnboarding: ClientOnboardingState.toProgress,
      SaveProfile: ClientOnboardingState.toProgress,
      AcceptTerms: ClientOnboardingState.toProgress,
      Submit: ClientOnboardingState.toProgress,
      StopReminders: ClientOnboardingState.toProgress,
      DeleteAccount: ClientOnboardingState.toProgress,
      DeleteClientAccount: (state, events) => {
        if (!Predicate.isTagged(state, "Deleted")) {
          return notDeleted(state);
        }

        return {
          outcome: events.length === 0 ? "already-deleted" : "deleted",
          requestedAt: state.requestedAt,
        };
      },
      ResolveAccountResolution: (_state, events) => {
        const [transition, ...others] = events;

        if (others.length === 0 && Predicate.isTagged(transition, "AccountWriteRetried")) {
          const { requestId, at, attempt } = transition;

          return {
            decision: MaintenanceDecision.cases.Retried.make({ requestId, decidedAt: at, nextAttempt: attempt }),
          };
        }

        if (others.length === 0 && Predicate.isTagged(transition, "AccountWriteAbandoned")) {
          const { requestId, at, attempt } = transition;

          return { decision: MaintenanceDecision.cases.Abandoned.make({ requestId, decidedAt: at, attempt }) };
        }

        return notOneTransition();
      },
    },
  },
  {
    description:
      "One client's onboarding workflow, keyed by their user id, from its start through submit and the account write to completion, churn, expiry or deletion.",
  },
) {}
