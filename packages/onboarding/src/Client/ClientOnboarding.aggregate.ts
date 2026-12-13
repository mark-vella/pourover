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
import {
  type AccountCase,
  type AccountCaseSeq,
  type ErasedThrough,
  accountCaseTimings,
  erasedThroughOf,
  openAccountCase,
} from "./AccountCase.ts";
import { AccountResolutionAuthority } from "./AccountResolutionAuthority.context.ts";
import { AccountResolutionDisabled } from "./AccountResolutionDisabled.rejection.ts";
import {
  type AccountWriteAttempt,
  AccountWriteOutcome,
  nextAttempt,
  pendingFirstAttempt,
} from "./AccountWriteOutcome.ts";
import { CaseReapplyAuthority } from "./CaseReapplyAuthority.context.ts";
import { CaseReapplyRefused } from "./CaseReapplyRefused.rejection.ts";
import { ChurnClient, Churned } from "./ChurnClient.command.ts";
import {
  ClientOnboardingState,
  type ReminderPreference,
  accountWriteOf,
  isPastExpiry,
  isPendingAttempt,
  pendingAttempt,
  toProgress,
} from "./ClientOnboardingState.ts";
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
import { OnboardingSubmitted, SubmissionRepeated, Submit } from "./Submit.command.ts";

const {
  Churned: ChurnedState,
  Completed,
  Deleted,
  Expired,
  Finishing,
  NeedsProfile,
  NeedsTerms,
  NotStarted,
  ReadyToSubmit,
} = ClientOnboardingState.cases;

type Resumable = Exclude<ClientOnboardingState, typeof ChurnedState.Type>;

type Incomplete = (typeof ChurnedState.Type)["resume"];

const sameProfile = Schema.toEquivalence(Profile);

const refuse = (step: Step, state: ClientOnboardingState) =>
  Effect.fail(StepNotAllowed.make({ step, progress: toProgress(state) }));

const saveProfile = (saved: Profile, profile: Profile) =>
  Effect.succeed(sameProfile(saved, profile) ? [] : [ProfileSaved.make({ profile })]);

const resuming = <Events extends ReadonlyArray<unknown>, Rejection>(
  state: ClientOnboardingState,
  now: DateTime.Utc,
  decide: (state: Resumable) => Effect.Effect<Events, Rejection>,
): Effect.Effect<ReadonlyArray<Events[number] | OnboardingResumed>, Rejection> =>
  Predicate.isTagged(state, "Churned")
    ? Effect.map(decide(state.resume), (events) => [OnboardingResumed.make({ at: now }), ...events])
    : decide(state);

const ofGeneration = (incomplete: Incomplete, generation: Generation) =>
  incomplete.generation === generation ? Option.some(incomplete) : Option.none();

const currentIncomplete = (state: ClientOnboardingState, generation: Generation): Option.Option<Incomplete> =>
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

const wantsReminders = (state: ClientOnboardingState) =>
  Match.valueTags(state, {
    NotStarted: ({ reminders }) => reminders === "active",
    NeedsProfile: ({ reminders }) => reminders === "active",
    NeedsTerms: ({ reminders }) => reminders === "active",
    ReadyToSubmit: ({ reminders }) => reminders === "active",
    Finishing: ({ reminders }) => reminders === "active",
    Completed: () => false,
    Churned: ({ resume }) => resume.reminders === "active",
    Expired: ({ reminders }) => reminders === "active",
    Deleted: () => false,
  });

const workflowGeneration = (state: ClientOnboardingState): Option.Option<Generation> =>
  Match.valueTags(state, {
    NotStarted: () => Option.none(),
    NeedsProfile: ({ generation }) => Option.some(generation),
    NeedsTerms: ({ generation }) => Option.some(generation),
    ReadyToSubmit: ({ generation }) => Option.some(generation),
    Finishing: () => Option.none(),
    Completed: () => Option.none(),
    Churned: ({ resume }) => Option.some(resume.generation),
    Expired: () => Option.none(),
    Deleted: () => Option.none(),
  });

const restoredGeneration = (state: ClientOnboardingState, through: ErasedThrough) =>
  Option.filter(workflowGeneration(state), (generation) => generation <= through);

export const startedAfter = (state: ClientOnboardingState, through: ErasedThrough) =>
  Option.isSome(workflowGeneration(state)) && Option.isNone(restoredGeneration(state, through));

const isExpirable = (state: ClientOnboardingState, generation: Generation) =>
  Option.contains(workflowGeneration(state), generation);

export const isRemindable = (state: ClientOnboardingState, generation: Generation) =>
  Option.exists(currentIncomplete(state, generation), wantsReminders);

const holdsWorkflow = (state: ClientOnboardingState) =>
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
  state: ClientOnboardingState,
  attempt: AccountWriteAttempt,
): Option.Option<AccountUnwritableReason> =>
  Option.flatMap(accountWriteOf(state), (outcome) =>
    Predicate.isTagged(outcome, "ResolutionRequired") && outcome.attempt === attempt
      ? Option.some(outcome.reason)
      : Option.none(),
  );

const maintainableReason = (state: ClientOnboardingState, attempt: AccountWriteAttempt, now: DateTime.Utc) =>
  isPastExpiry(state, now, accountCaseTimings) ? Option.none() : unresolvedReason(state, attempt);

const ofCase = (accountCase: AccountCase | undefined, openedSeq: AccountCaseSeq) =>
  accountCase !== undefined && accountCase.openedSeq === openedSeq ? Option.some(accountCase) : Option.none();

const namedCase = (state: ClientOnboardingState, openedSeq: AccountCaseSeq) =>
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

export const isReviewable = (state: ClientOnboardingState, openedSeq: AccountCaseSeq) =>
  Option.exists(namedCase(state, openedSeq), ({ outcome }) => outcome === "unresolved");

const predatesCase = (state: ClientOnboardingState, openedSeq: AccountCaseSeq) =>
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

export const expiredThrough = (state: ClientOnboardingState, through: ErasedThrough) =>
  Predicate.isTagged(state, "Expired") && state.erasedThrough === through ? Option.some(state) : Option.none();

const writesResolutions = Effect.flatMap(Effect.serviceOption(AccountResolutionAuthority), (authority) =>
  Option.contains(authority, "record") ? Effect.void : Effect.fail(AccountResolutionDisabled.make({})),
);

const reapplying = Effect.flatMap(Effect.serviceOption(CaseReapplyAuthority), (authority) =>
  Option.isSome(authority) ? Effect.void : Effect.fail(CaseReapplyRefused.make({})),
);

const maintainsDeletion = Effect.flatMap(Effect.serviceOption(MaintenanceDeletionAuthority), (authority) =>
  Option.isSome(authority) ? Effect.void : Effect.fail(MaintenanceDeletionRefused.make({})),
);

const requestDeletion = (state: ClientOnboardingState, now: DateTime.Utc) =>
  Predicate.isTagged(state, "Deleted") ? [] : [AccountDeletionRequested.make({ at: now })];

const cannotApply = (event: string, state: ClientOnboardingState): never => {
  throw new Error(`ClientOnboarding cannot apply ${event} in state ${state._tag}`);
};

const notDeleted = (state: ClientOnboardingState): never => {
  throw new Error(`DeleteClientAccount must leave ClientOnboarding Deleted, not ${state._tag}`);
};

const notOneTransition = (): never => {
  throw new Error("ResolveAccountResolution must decide exactly one retry or abandonment");
};

export class ClientOnboarding extends Domain.Aggregate(
  "ClientOnboarding",
  {
    id: UserId,
    state: ClientOnboardingState,
    initial: NotStarted.make({ reminders: "active" }),
    commands: [
      StartOnboarding,
      SaveProfile,
      AcceptTerms,
      Submit,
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
      StartOnboarding: Effect.fn(function* (state, _command, { id, now }) {
        yield* ownWorkflow(id);

        return yield* resuming(state, now, (current) =>
          Effect.succeed(
            Match.valueTags(current, {
              NotStarted: () => [OnboardingStarted.make({ at: now })],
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
      SaveProfile: Effect.fn(function* (state, command, { id, now }) {
        yield* ownWorkflow(id);

        return yield* resuming(state, now, (current) =>
          Match.valueTags(current, {
            NotStarted: () => Effect.succeed([ProfileSaved.make({ profile: command.profile })]),
            NeedsProfile: () => Effect.succeed([ProfileSaved.make({ profile: command.profile })]),
            NeedsTerms: ({ profile }) => saveProfile(profile, command.profile),
            ReadyToSubmit: ({ profile }) => saveProfile(profile, command.profile),
            Finishing: () => refuse("profile", state),
            Completed: () => refuse("profile", state),
            Expired: () => refuse("profile", state),
            Deleted: () => refuse("profile", state),
          }),
        );
      }),
      AcceptTerms: Effect.fn(function* (state, _command, { id, now }) {
        yield* ownWorkflow(id);

        return yield* resuming(state, now, (current) =>
          Match.valueTags(current, {
            NotStarted: () => refuse("terms", state),
            NeedsProfile: () => refuse("terms", state),
            NeedsTerms: () => Effect.succeed([TermsAccepted.make({ at: now })]),
            ReadyToSubmit: () => Effect.succeed([]),
            Finishing: () => refuse("terms", state),
            Completed: () => refuse("terms", state),
            Expired: () => refuse("terms", state),
            Deleted: () => refuse("terms", state),
          }),
        );
      }),
      Submit: Effect.fn(function* (state, _command, { id, now }) {
        yield* ownWorkflow(id);

        return yield* resuming(state, now, (current) =>
          Match.valueTags(current, {
            NotStarted: () => refuse("submit", state),
            NeedsProfile: () => refuse("submit", state),
            NeedsTerms: () => refuse("submit", state),
            ReadyToSubmit: () => Effect.succeed([OnboardingSubmitted.make({ at: now })]),
            Finishing: ({ accountWrite }) =>
              Effect.succeed(
                Predicate.isTagged(accountWrite, "Pending")
                  ? [SubmissionRepeated.make({ at: now, attempt: accountWrite.attempt })]
                  : [],
              ),
            Completed: () => Effect.succeed([]),
            Expired: () => refuse("submit", state),
            Deleted: () => refuse("submit", state),
          }),
        );
      }),
      StopReminders: Effect.fn(function* (state, _command, { id, now }) {
        yield* ownWorkflow(id);

        return wantsReminders(state) ? [RemindersStopped.make({ at: now })] : [];
      }),
      DeleteAccount: Effect.fn(function* (state, _command, { id, now }) {
        yield* ownWorkflow(id);

        if (Predicate.isTagged(state, "Deleted")) {
          return [];
        }

        yield* recentSignIn(now);

        return requestDeletion(state, now);
      }),
      DeleteClientAccount: Effect.fn(function* (state, _command, { now }) {
        yield* maintainsDeletion;

        return requestDeletion(state, now);
      }),
      CompleteOnboarding: (state, { attempt }, { now }) =>
        isPendingAttempt(state, attempt) ? [OnboardingCompleted.make({ at: now })] : [],
      RecheckAccountWrite: (state, _command, { now }) =>
        Option.match(pendingAttempt(state), {
          onNone: () => [],
          onSome: (attempt) => [AccountWriteRechecked.make({ at: now, attempt })],
        }),
      RequireAccountResolution: Effect.fn(function* (state, { attempt, reason }, { now }) {
        yield* writesResolutions;

        return isPendingAttempt(state, attempt) ? [AccountResolutionRequired.make({ at: now, attempt, reason })] : [];
      }),
      RetryAccountResolution: Effect.fn(function* (state, { attempt, requestId }, { now }) {
        yield* writesResolutions;

        return Option.isSome(maintainableReason(state, attempt, now))
          ? [AccountWriteRetried.make({ at: now, attempt: nextAttempt(attempt), requestId })]
          : [];
      }),
      AbandonAccountResolution: Effect.fn(function* (state, { attempt, requestId }, { now }) {
        yield* writesResolutions;

        return Option.isSome(maintainableReason(state, attempt, now))
          ? [AccountWriteAbandoned.make({ at: now, attempt, requestId })]
          : [];
      }),
      ResolveAccountResolution: Effect.fn(function* (state, { action, attempt, requestId }, { now }) {
        yield* writesResolutions;

        if (!holdsWorkflow(state)) {
          return yield* MaintenanceTargetMissing.make({});
        }

        if (Option.isNone(maintainableReason(state, attempt, now))) {
          return yield* MaintenanceNotApplicable.make({});
        }

        return Match.value(action).pipe(
          Match.when("retry", () => [AccountWriteRetried.make({ at: now, attempt: nextAttempt(attempt), requestId })]),
          Match.when("abandon", () => [AccountWriteAbandoned.make({ at: now, attempt, requestId })]),
          Match.exhaustive,
        );
      }),
      RemindClient: (state, { stage, generation }) =>
        isRemindable(state, generation) ? [ReminderDue.make({ stage, generation })] : [],
      ChurnClient: (state, { generation }, { now }) =>
        Option.isSome(currentIncomplete(state, generation)) ? [Churned.make({ at: now })] : [],
      ExpireWorkflow: (state, { generation }, { now }) =>
        isExpirable(state, generation) ? [WorkflowExpired.make({ generation, at: now })] : [],
      ReviewAccountCase: (state, { stage, openedSeq }) =>
        Option.match(namedCase(state, openedSeq), {
          onNone: () => [],
          onSome: ({ accountCase, outcome }) =>
            outcome === "unresolved"
              ? [AccountCaseReviewDue.make({ stage, openedSeq, openedAt: accountCase.openedAt })]
              : [],
        }),
      ExpireAccountCase: (state, { openedSeq }, { now }) =>
        Option.match(namedCase(state, openedSeq), {
          onNone: () => [],
          onSome: ({ accountCase, outcome }) => [
            AccountCaseExpired.make({ at: now, openedSeq, openedAt: accountCase.openedAt, outcome }),
          ],
        }),
      ExpireRestoredCase: Effect.fn(function* (state, { openedSeq, openedAt }, { now }) {
        yield* reapplying;

        return predatesCase(state, openedSeq)
          ? [AccountCaseExpired.make({ at: now, openedSeq, openedAt, outcome: "unresolved" })]
          : [];
      }),
      ExpireRestoredWorkflow: Effect.fn(function* (state, { through }, { now }) {
        yield* reapplying;

        return Option.match(restoredGeneration(state, through), {
          onNone: () => [],
          onSome: (generation) => [WorkflowExpired.make({ generation, at: now })],
        });
      }),
      DeleteRestoredAccount: Effect.fn(function* (state, { requestedAt }) {
        yield* reapplying;

        return requestDeletion(state, requestedAt);
      }),
      ConfirmCaseErased: (state, { through }, { now }) =>
        Option.isSome(expiredThrough(state, through)) ? [CaseErased.make({ at: now, through })] : [],
    },
    evolve: {
      OnboardingStarted: (state, { at }, envelope) =>
        Match.valueTags(state, {
          NotStarted: ({ reminders }) =>
            NeedsProfile.make({ startedAt: at, generation: generationOf(envelope), reminders }),
          NeedsProfile: () => cannotApply("OnboardingStarted", state),
          NeedsTerms: () => cannotApply("OnboardingStarted", state),
          ReadyToSubmit: () => cannotApply("OnboardingStarted", state),
          Finishing: () => cannotApply("OnboardingStarted", state),
          Completed: () => cannotApply("OnboardingStarted", state),
          Churned: () => cannotApply("OnboardingStarted", state),
          Expired: () => cannotApply("OnboardingStarted", state),
          Deleted: () => cannotApply("OnboardingStarted", state),
        }),
      ProfileSaved: (state, { profile }, envelope) =>
        Match.valueTags(state, {
          NotStarted: ({ reminders }) => NeedsTerms.make({ profile, generation: generationOf(envelope), reminders }),
          NeedsProfile: ({ reminders }) => NeedsTerms.make({ profile, generation: generationOf(envelope), reminders }),
          NeedsTerms: ({ reminders }) => NeedsTerms.make({ profile, generation: generationOf(envelope), reminders }),
          ReadyToSubmit: (ready) => ReadyToSubmit.make({ ...ready, profile, generation: generationOf(envelope) }),
          Finishing: () => cannotApply("ProfileSaved", state),
          Completed: () => cannotApply("ProfileSaved", state),
          Churned: () => cannotApply("ProfileSaved", state),
          Expired: () => cannotApply("ProfileSaved", state),
          Deleted: () => cannotApply("ProfileSaved", state),
        }),
      TermsAccepted: (state, { at }, envelope) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("TermsAccepted", state),
          NeedsProfile: () => cannotApply("TermsAccepted", state),
          NeedsTerms: ({ profile, reminders }) =>
            ReadyToSubmit.make({ profile, termsAcceptedAt: at, generation: generationOf(envelope), reminders }),
          ReadyToSubmit: () => cannotApply("TermsAccepted", state),
          Finishing: () => cannotApply("TermsAccepted", state),
          Completed: () => cannotApply("TermsAccepted", state),
          Churned: () => cannotApply("TermsAccepted", state),
          Expired: () => cannotApply("TermsAccepted", state),
          Deleted: () => cannotApply("TermsAccepted", state),
        }),
      OnboardingSubmitted: (state, { at }) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("OnboardingSubmitted", state),
          NeedsProfile: () => cannotApply("OnboardingSubmitted", state),
          NeedsTerms: () => cannotApply("OnboardingSubmitted", state),
          ReadyToSubmit: ({ profile, termsAcceptedAt, reminders }) =>
            Finishing.make({ profile, termsAcceptedAt, submittedAt: at, accountWrite: pendingFirstAttempt, reminders }),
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
      AccountResolutionRequired: (state, { at, attempt, reason }, envelope) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("AccountResolutionRequired", state),
          NeedsProfile: () => cannotApply("AccountResolutionRequired", state),
          NeedsTerms: () => cannotApply("AccountResolutionRequired", state),
          ReadyToSubmit: () => cannotApply("AccountResolutionRequired", state),
          Finishing: (finishing) =>
            Finishing.make({
              ...finishing,
              accountWrite: AccountWriteOutcome.cases.ResolutionRequired.make({ attempt, reason, at }),
              case: finishing.case ?? openAccountCase(at, envelope),
            }),
          Completed: () => cannotApply("AccountResolutionRequired", state),
          Churned: () => cannotApply("AccountResolutionRequired", state),
          Expired: () => cannotApply("AccountResolutionRequired", state),
          Deleted: () => cannotApply("AccountResolutionRequired", state),
        }),
      AccountWriteRetried: (state, { attempt }) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("AccountWriteRetried", state),
          NeedsProfile: () => cannotApply("AccountWriteRetried", state),
          NeedsTerms: () => cannotApply("AccountWriteRetried", state),
          ReadyToSubmit: () => cannotApply("AccountWriteRetried", state),
          Finishing: (finishing) =>
            Finishing.make({ ...finishing, accountWrite: AccountWriteOutcome.cases.Pending.make({ attempt }) }),
          Completed: () => cannotApply("AccountWriteRetried", state),
          Churned: () => cannotApply("AccountWriteRetried", state),
          Expired: () => cannotApply("AccountWriteRetried", state),
          Deleted: () => cannotApply("AccountWriteRetried", state),
        }),
      AccountWriteAbandoned: (state, { at, attempt }) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("AccountWriteAbandoned", state),
          NeedsProfile: () => cannotApply("AccountWriteAbandoned", state),
          NeedsTerms: () => cannotApply("AccountWriteAbandoned", state),
          ReadyToSubmit: () => cannotApply("AccountWriteAbandoned", state),
          Finishing: (finishing) =>
            Option.match(unresolvedReason(finishing, attempt), {
              onNone: () => cannotApply("AccountWriteAbandoned", state),
              onSome: (reason) =>
                Finishing.make({
                  ...finishing,
                  accountWrite: AccountWriteOutcome.cases.Abandoned.make({ attempt, reason, at }),
                }),
            }),
          Completed: () => cannotApply("AccountWriteAbandoned", state),
          Churned: () => cannotApply("AccountWriteAbandoned", state),
          Expired: () => cannotApply("AccountWriteAbandoned", state),
          Deleted: () => cannotApply("AccountWriteAbandoned", state),
        }),
      OnboardingCompleted: (state, { at }) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("OnboardingCompleted", state),
          NeedsProfile: () => cannotApply("OnboardingCompleted", state),
          NeedsTerms: () => cannotApply("OnboardingCompleted", state),
          ReadyToSubmit: () => cannotApply("OnboardingCompleted", state),
          Finishing: ({ _tag, accountWrite: _accountWrite, reminders: _reminders, ...finished }) =>
            Completed.make({ ...finished, completedAt: at }),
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
      Churned: (state, { at }) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("Churned", state),
          NeedsProfile: (resume) => ChurnedState.make({ churnedAt: at, resume }),
          NeedsTerms: (resume) => ChurnedState.make({ churnedAt: at, resume }),
          ReadyToSubmit: (resume) => ChurnedState.make({ churnedAt: at, resume }),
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
      AccountCaseExpired: (state, { at, openedAt, outcome }, envelope) => {
        const expire = (reminders: ReminderPreference) =>
          outcome === "unresolved"
            ? Expired.make({
                expiredAt: at,
                caseOpenedAt: openedAt,
                erasedThrough: erasedThroughOf(envelope),
                reminders,
              })
            : cannotApply("AccountCaseExpired", state);

        return Match.valueTags(state, {
          NotStarted: () => cannotApply("AccountCaseExpired", state),
          NeedsProfile: ({ reminders }) => expire(reminders),
          NeedsTerms: ({ reminders }) => expire(reminders),
          ReadyToSubmit: ({ reminders }) => expire(reminders),
          Finishing: ({ reminders }) => expire(reminders),
          Completed: ({ _tag, case: _case, ...completed }) =>
            outcome === "resolved" ? Completed.make(completed) : cannotApply("AccountCaseExpired", state),
          Churned: ({ resume }) => expire(resume.reminders),
          Expired: () => cannotApply("AccountCaseExpired", state),
          Deleted: () => cannotApply("AccountCaseExpired", state),
        });
      },
      CaseErased: (state, { through }) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("CaseErased", state),
          NeedsProfile: () => cannotApply("CaseErased", state),
          NeedsTerms: () => cannotApply("CaseErased", state),
          ReadyToSubmit: () => cannotApply("CaseErased", state),
          Finishing: () => cannotApply("CaseErased", state),
          Completed: () => cannotApply("CaseErased", state),
          Churned: () => cannotApply("CaseErased", state),
          Expired: (expired) =>
            expired.erasedThrough === through
              ? NotStarted.make({ reminders: expired.reminders })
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
          Churned: ({ resume }) => ({ ...resume, generation: generationOf(envelope) }),
          Expired: () => cannotApply("OnboardingResumed", state),
          Deleted: () => cannotApply("OnboardingResumed", state),
        }),
      AccountDeletionRequested: (_state, { at }, envelope) =>
        Deleted.make({ requestedAt: at, erasedThrough: erasedThroughOf(envelope) }),
      WorkflowExpired: (state) =>
        Match.valueTags(state, {
          NotStarted: () => cannotApply("WorkflowExpired", state),
          NeedsProfile: ({ reminders }) => NotStarted.make({ reminders }),
          NeedsTerms: ({ reminders }) => NotStarted.make({ reminders }),
          ReadyToSubmit: ({ reminders }) => NotStarted.make({ reminders }),
          Finishing: () => cannotApply("WorkflowExpired", state),
          Completed: () => cannotApply("WorkflowExpired", state),
          Churned: ({ resume }) => NotStarted.make({ reminders: resume.reminders }),
          Expired: () => cannotApply("WorkflowExpired", state),
          Deleted: () => cannotApply("WorkflowExpired", state),
        }),
    },
    reply: {
      StartOnboarding: toProgress,
      SaveProfile: toProgress,
      AcceptTerms: toProgress,
      Submit: toProgress,
      StopReminders: toProgress,
      DeleteAccount: toProgress,
      DeleteClientAccount: (state, events) =>
        Predicate.isTagged(state, "Deleted")
          ? { outcome: events.length === 0 ? "already-deleted" : "deleted", requestedAt: state.requestedAt }
          : notDeleted(state),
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
