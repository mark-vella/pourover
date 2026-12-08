import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";

import { describe, expect, it } from "@effect/vitest";

import { AbandonAccountResolution, AccountWriteAbandoned } from "../src/Client/AbandonAccountResolution.command.ts";
import { AcceptTerms, TermsAccepted } from "../src/Client/AcceptTerms.command.ts";
import { AccountCase, AccountCaseSeq, ErasedThrough, accountCaseTimings } from "../src/Client/AccountCase.ts";
import {
  type AccountResolution,
  AccountResolutionAuthority,
} from "../src/Client/AccountResolutionAuthority.context.ts";
import type { AccountResolutionDisabled } from "../src/Client/AccountResolutionDisabled.rejection.ts";
import {
  AccountResolutionRequestId,
  AccountWriteOutcome,
  StoredAccountWriteOutcome,
  firstAttempt,
  nextAttempt,
  pendingFirstAttempt,
} from "../src/Client/AccountWriteOutcome.ts";
import { ChurnClient, Churned as ChurnedEvent } from "../src/Client/ChurnClient.command.ts";
import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { ClientOnboardingState, toProgress } from "../src/Client/ClientOnboardingState.ts";
import { CompleteOnboarding, OnboardingCompleted } from "../src/Client/CompleteOnboarding.command.ts";
import { CaseErased } from "../src/Client/ConfirmCaseErased.command.ts";
import { AccountDeletionRequested, DeleteAccount } from "../src/Client/DeleteAccount.command.ts";
import { AccountCaseExpired, ExpireAccountCase } from "../src/Client/ExpireAccountCase.command.ts";
import { ExpireWorkflow, WorkflowExpired } from "../src/Client/ExpireWorkflow.command.ts";
import { Generation } from "../src/Client/Generation.ts";
import { MaintenanceNotApplicable } from "../src/Client/MaintenanceNotApplicable.rejection.ts";
import { MaintenanceRequestId } from "../src/Client/MaintenanceRequestId.ts";
import { OnboardingResumed } from "../src/Client/OnboardingResumed.event.ts";
import { AccountWriteRechecked, RecheckAccountWrite } from "../src/Client/RecheckAccountWrite.command.ts";
import { RemindClient, ReminderDue } from "../src/Client/RemindClient.command.ts";
import { AccountResolutionRequired, RequireAccountResolution } from "../src/Client/RequireAccountResolution.command.ts";
import { ResolveAccountResolution } from "../src/Client/ResolveAccountResolution.command.ts";
import { AccountWriteRetried, RetryAccountResolution } from "../src/Client/RetryAccountResolution.command.ts";
import { AccountCaseReviewDue, ReviewAccountCase } from "../src/Client/ReviewAccountCase.command.ts";
import { ProfileSaved, SaveProfile } from "../src/Client/SaveProfile.command.ts";
import { OnboardingStarted, StartOnboarding } from "../src/Client/StartOnboarding.command.ts";
import { RemindersStopped, StopReminders } from "../src/Client/StopReminders.command.ts";
import { OnboardingSubmitted, SubmissionRepeated, Submit } from "../src/Client/Submit.command.ts";
import { diagnose } from "../src/ClientMaintenanceInspection.ts";
import { CurrentActor } from "../src/CurrentActor.context.ts";
import type { OnboardingForbidden } from "../src/OnboardingForbidden.rejection.ts";
import { Profile } from "../src/Profile.ts";
import { ProfileInput } from "../src/ProfileInput.ts";
import { Progress, Step } from "../src/Progress.ts";
import { StepNotAllowed } from "../src/StepNotAllowed.rejection.ts";
import { UserId } from "../src/UserId.ts";
import accountCaseRetention from "./fixtures/account-case-retention/fixtures.json" with { type: "json" };
import accountCaseTimers from "./fixtures/account-case-timers/fixtures.json" with { type: "json" };
import accountDeletion from "./fixtures/account-deletion/fixtures.json" with { type: "json" };
import accountResolution from "./fixtures/account-resolution/fixtures.json" with { type: "json" };
import caseErasure from "./fixtures/case-erasure/fixtures.json" with { type: "json" };
import keyedCommands from "./fixtures/keyed-commands/fixtures.json" with { type: "json" };
import preAccountCaseRetention from "./fixtures/pre-account-case-retention/fixtures.json" with { type: "json" };
import preAccountDeletion from "./fixtures/pre-account-deletion/fixtures.json" with { type: "json" };
import preAccountResolution from "./fixtures/pre-account-resolution/fixtures.json" with { type: "json" };
import preDisplayNameLimit from "./fixtures/pre-display-name-limit/fixtures.json" with { type: "json" };
import preReminderMail from "./fixtures/pre-reminder-mail/fixtures.json" with { type: "json" };
import preReminders from "./fixtures/pre-reminders/fixtures.json" with { type: "json" };
import preStartOnboarding from "./fixtures/pre-start-onboarding/fixtures.json" with { type: "json" };
import { decodeCommands, decodeEvents, decodeReplies, decodeStates, refuseCommands } from "./ReleaseFixtures.ts";

const { Churned, Completed, Finishing, NeedsProfile, NeedsTerms, NotStarted, ReadyToSubmit } =
  ClientOnboardingState.cases;

type DecideContext = Parameters<typeof ClientOnboarding.definition.decide.RemindClient>[2];

const target = UserId.make("u-sam");

// A job stored before beta.88 holds its command without the key field `keyOf` reads (@alchemy.run/domain/src/Kernel.ts:1635 decodes it).
const missingUserId = 'Missing key\n  at ["userId"]';

const decideAt = (now: DateTime.Utc): DecideContext => ({
  id: target,
  commandId: "mixed-version",
  stream: "ClientOnboarding/u-sam",
  version: 0,
  now,
});

const profile: Profile = { displayName: "Sam", countryCode: "MT" };

const startedAt = DateTime.makeUnsafe("2026-10-27T08:30:00Z");

const termsAcceptedAt = DateTime.makeUnsafe("2026-10-27T09:00:00Z");

const submittedAt = DateTime.makeUnsafe("2026-10-27T10:00:00Z");

const repeatedAt = DateTime.makeUnsafe("2026-10-27T10:00:45Z");

const completedAt = DateTime.makeUnsafe("2026-10-27T10:01:30Z");

const recheckedAt = DateTime.makeUnsafe("2026-10-27T11:00:00Z");

const churnedAt = DateTime.makeUnsafe("2026-11-27T09:00:00Z");

const resumedAt = DateTime.makeUnsafe("2026-11-28T09:00:00Z");

const noGeneration = Generation.make(0);

const second = Generation.make(2);

const decidedWith =
  (authority: AccountResolution) =>
  <A>(
    decision:
      | ReadonlyArray<A>
      | AccountResolutionDisabled
      | Effect.Effect<ReadonlyArray<A>, AccountResolutionDisabled, AccountResolutionAuthority>,
  ) =>
    Effect.isEffect(decision)
      ? Effect.provideService(decision, AccountResolutionAuthority, authority)
      : Effect.die("a resolution command decided without an Effect");

describe("pre-start-onboarding fixtures, decoded with the current schemas", () => {
  it.effect("decode every stored state", () =>
    Effect.gen(function* () {
      const states = yield* decodeStates(preStartOnboarding);

      expect(states).toEqual({
        NotStarted: NotStarted.make({ reminders: "active" }),
        NeedsTerms: NeedsTerms.make({ profile, generation: noGeneration, reminders: "active" }),
        ReadyToSubmit: ReadyToSubmit.make({ profile, termsAcceptedAt, generation: noGeneration, reminders: "active" }),
        Finishing: Finishing.make({
          reminders: "active",
          profile,
          termsAcceptedAt,
          submittedAt,
          accountWrite: pendingFirstAttempt,
        }),
        Completed: Completed.make({ profile, termsAcceptedAt, submittedAt, completedAt }),
      });
    }),
  );

  it.effect("decode every stored event", () =>
    Effect.gen(function* () {
      const events = yield* decodeEvents(preStartOnboarding);

      expect(events).toStrictEqual([
        ProfileSaved.make({ profile }),
        TermsAccepted.make({ at: termsAcceptedAt }),
        OnboardingSubmitted.make({ at: submittedAt }),
        SubmissionRepeated.make({ at: repeatedAt, attempt: firstAttempt }),
        OnboardingCompleted.make({ at: completedAt }),
        AccountWriteRechecked.make({ at: recheckedAt, attempt: firstAttempt }),
      ]);
    }),
  );

  it.effect("decode the Progress reply of every state", () =>
    Effect.gen(function* () {
      const replies = yield* decodeReplies(preStartOnboarding);

      expect(replies).toEqual({
        NotStarted: { state: "not-started", next: ["profile"] },
        NeedsTerms: { state: "in-progress", profile, next: ["profile", "terms"] },
        ReadyToSubmit: { state: "in-progress", profile, termsAcceptedAt, next: ["profile", "submit"] },
        Finishing: { state: "finishing", profile, termsAcceptedAt, submittedAt, next: ["submit"] },
        Completed: { state: "completed", profile, termsAcceptedAt, submittedAt, next: [] },
      });
    }),
  );
});

describe("pre-reminders fixtures, decoded with the current schemas", () => {
  it.effect("decode every stored state, giving an incomplete one generation 0", () =>
    Effect.gen(function* () {
      const states = yield* decodeStates(preReminders);

      expect(states).toEqual({
        NotStarted: NotStarted.make({ reminders: "active" }),
        NeedsProfile: NeedsProfile.make({ startedAt, generation: noGeneration, reminders: "active" }),
        NeedsTerms: NeedsTerms.make({ profile, generation: noGeneration, reminders: "active" }),
        ReadyToSubmit: ReadyToSubmit.make({ profile, termsAcceptedAt, generation: noGeneration, reminders: "active" }),
        Finishing: Finishing.make({
          reminders: "active",
          profile,
          termsAcceptedAt,
          submittedAt,
          accountWrite: pendingFirstAttempt,
        }),
        Completed: Completed.make({ profile, termsAcceptedAt, submittedAt, completedAt }),
      });
    }),
  );

  it.effect("remind no stored state when the first generation's timer fires", () =>
    Effect.gen(function* () {
      const states = yield* decodeStates(preReminders);

      const remind = RemindClient.make({ userId: target, stage: "12h", generation: Generation.make(1) });
      const context = decideAt(completedAt);

      const reminders = Record.map(states, (state) =>
        ClientOnboarding.definition.decide.RemindClient(state, remind, context),
      );

      expect(reminders).toStrictEqual({
        NotStarted: [],
        NeedsProfile: [],
        NeedsTerms: [],
        ReadyToSubmit: [],
        Finishing: [],
        Completed: [],
      });
    }),
  );

  it.effect("decode every stored event", () =>
    Effect.gen(function* () {
      const events = yield* decodeEvents(preReminders);

      expect(events).toStrictEqual([
        OnboardingStarted.make({ at: startedAt }),
        ProfileSaved.make({ profile }),
        TermsAccepted.make({ at: termsAcceptedAt }),
        OnboardingSubmitted.make({ at: submittedAt }),
        SubmissionRepeated.make({ at: repeatedAt, attempt: firstAttempt }),
        OnboardingCompleted.make({ at: completedAt }),
        AccountWriteRechecked.make({ at: recheckedAt, attempt: firstAttempt }),
      ]);
    }),
  );

  it.effect("decode the Progress reply of every state", () =>
    Effect.gen(function* () {
      const replies = yield* decodeReplies(preReminders);

      expect(replies).toEqual({
        NotStarted: { state: "not-started", next: ["profile"] },
        NeedsProfile: { state: "in-progress", next: ["profile"] },
        NeedsTerms: { state: "in-progress", profile, next: ["profile", "terms"] },
        ReadyToSubmit: { state: "in-progress", profile, termsAcceptedAt, next: ["profile", "submit"] },
        Finishing: { state: "finishing", profile, termsAcceptedAt, submittedAt, next: ["submit"] },
        Completed: { state: "completed", profile, termsAcceptedAt, submittedAt, next: [] },
      });
    }),
  );
});

describe("pre-reminder-mail fixtures, decoded with the current schemas", () => {
  it.effect("decode every stored state, giving each one that can be reminded active reminders", () =>
    Effect.gen(function* () {
      const states = yield* decodeStates(preReminderMail);

      expect(states).toEqual({
        NotStarted: NotStarted.make({ reminders: "active" }),
        NeedsProfile: NeedsProfile.make({ startedAt, generation: second, reminders: "active" }),
        NeedsTerms: NeedsTerms.make({ profile, generation: second, reminders: "active" }),
        ReadyToSubmit: ReadyToSubmit.make({ profile, termsAcceptedAt, generation: second, reminders: "active" }),
        Finishing: Finishing.make({
          reminders: "active",
          profile,
          termsAcceptedAt,
          submittedAt,
          accountWrite: pendingFirstAttempt,
        }),
        Completed: Completed.make({ profile, termsAcceptedAt, submittedAt, completedAt }),
        Churned: Churned.make({
          churnedAt,
          resume: NeedsTerms.make({ profile, generation: second, reminders: "active" }),
        }),
      });
    }),
  );

  it.effect("remind and churn each stored incomplete state for its own generation", () =>
    Effect.gen(function* () {
      const states = yield* decodeStates(preReminderMail);

      const remind = RemindClient.make({ userId: target, stage: "1w", generation: second });
      const churn = ChurnClient.make({ userId: target, generation: second });
      const context = decideAt(churnedAt);
      const decide = ClientOnboarding.definition.decide;

      const outcomes = Record.map(states, (state) => ({
        remind: decide.RemindClient(state, remind, context),
        churn: decide.ChurnClient(state, churn, context),
      }));

      const reminded = { remind: [ReminderDue.make({ stage: "1w", generation: second })] };
      const churned = { churn: [ChurnedEvent.make({ at: churnedAt })] };

      expect(outcomes).toStrictEqual({
        NotStarted: { remind: [], churn: [] },
        NeedsProfile: { ...reminded, ...churned },
        NeedsTerms: { ...reminded, ...churned },
        ReadyToSubmit: { ...reminded, ...churned },
        Finishing: { remind: [], churn: [] },
        Completed: { remind: [], churn: [] },
        Churned: { remind: [], churn: [] },
      });
    }),
  );

  it.effect("decode every stored event", () =>
    Effect.gen(function* () {
      const events = yield* decodeEvents(preReminderMail);

      expect(events).toStrictEqual([
        OnboardingStarted.make({ at: startedAt }),
        OnboardingResumed.make({ at: resumedAt }),
        ProfileSaved.make({ profile }),
        TermsAccepted.make({ at: termsAcceptedAt }),
        OnboardingSubmitted.make({ at: submittedAt }),
        SubmissionRepeated.make({ at: repeatedAt, attempt: firstAttempt }),
        OnboardingCompleted.make({ at: completedAt }),
        AccountWriteRechecked.make({ at: recheckedAt, attempt: firstAttempt }),
        ReminderDue.make({ stage: "1w", generation: second }),
        ChurnedEvent.make({ at: churnedAt }),
      ]);
    }),
  );

  it.effect("decode the Progress reply of every state", () =>
    Effect.gen(function* () {
      const replies = yield* decodeReplies(preReminderMail);

      expect(replies).toEqual({
        NotStarted: { state: "not-started", next: ["profile"] },
        NeedsProfile: { state: "in-progress", next: ["profile"] },
        NeedsTerms: { state: "in-progress", profile, next: ["profile", "terms"] },
        ReadyToSubmit: { state: "in-progress", profile, termsAcceptedAt, next: ["profile", "submit"] },
        Finishing: { state: "finishing", profile, termsAcceptedAt, submittedAt, next: ["submit"] },
        Completed: { state: "completed", profile, termsAcceptedAt, submittedAt, next: [] },
        Churned: { state: "churned", profile, next: ["profile", "terms"] },
      });
    }),
  );
});

describe("pre-display-name-limit fixtures, decoded with the current schemas", () => {
  const longProfile: Profile = {
    displayName: "Sam Longname Longname Longname Longname Longname Longname Longname Longname Longname Longname",
    countryCode: "MT",
  };

  const resume = NeedsTerms.make({ profile: longProfile, generation: second, reminders: "active" });

  it.effect("decode every stored state with a display name longer than new input may be", () =>
    Effect.gen(function* () {
      const states = yield* decodeStates(preDisplayNameLimit);

      expect(states).toEqual({
        NeedsTerms: resume,
        ReadyToSubmit: ReadyToSubmit.make({
          profile: longProfile,
          termsAcceptedAt,
          generation: second,
          reminders: "active",
        }),
        Finishing: Finishing.make({
          reminders: "active",
          profile: longProfile,
          termsAcceptedAt,
          submittedAt,
          accountWrite: pendingFirstAttempt,
        }),
        Completed: Completed.make({ profile: longProfile, termsAcceptedAt, submittedAt, completedAt }),
        Churned: Churned.make({ churnedAt, resume }),
      });
    }),
  );

  it.effect("decode the stored ProfileSaved event", () =>
    Effect.gen(function* () {
      const events = yield* decodeEvents(preDisplayNameLimit);

      expect(events).toStrictEqual([ProfileSaved.make({ profile: longProfile })]);
    }),
  );

  it.effect("decode the Progress reply of every state", () =>
    Effect.gen(function* () {
      const replies = yield* decodeReplies(preDisplayNameLimit);

      expect(replies).toEqual({
        NeedsTerms: { state: "in-progress", profile: longProfile, next: ["profile", "terms"] },
        ReadyToSubmit: {
          state: "in-progress",
          profile: longProfile,
          termsAcceptedAt,
          next: ["profile", "submit"],
        },
        Finishing: { state: "finishing", profile: longProfile, termsAcceptedAt, submittedAt, next: ["submit"] },
        Completed: { state: "completed", profile: longProfile, termsAcceptedAt, submittedAt, next: [] },
        Churned: { state: "churned", profile: longProfile, next: ["profile", "terms"] },
      });
    }),
  );

  it.effect("refuse the stored display name as a new SaveProfile input", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(Schema.decodeEffect(ProfileInput)(longProfile));

      expect(failure.message).toBe('Expected a string with at most 64 code points\n  at ["displayName"]');
    }),
  );
});

const ProgressBeforeReminders = Schema.Struct({
  state: Schema.Literals(["not-started", "in-progress", "finishing", "completed"]),
  profile: Schema.optionalKey(Profile),
  termsAcceptedAt: Schema.optionalKey(Schema.DateTimeUtc),
  submittedAt: Schema.optionalKey(Schema.DateTimeUtc),
  next: Schema.Array(Step),
});

describe("a client built before reminders reading a churned reply", () => {
  it.effect("cannot decode it, so its call fails instead of showing a state it does not know", () =>
    Effect.gen(function* () {
      const churned = Churned.make({
        churnedAt: completedAt,
        resume: NeedsTerms.make({ profile, generation: Generation.make(1), reminders: "active" }),
      });

      const sent = yield* Schema.encodeEffect(Progress.pipe(Schema.toCodecJson, Schema.fromJsonString))(
        toProgress(churned),
      );

      const failure = yield* Effect.flip(
        Schema.decodeEffect(ProgressBeforeReminders.pipe(Schema.toCodecJson, Schema.fromJsonString))(sent),
      );

      expect({ sent, failure: failure.message }).toStrictEqual({
        sent: '{"state":"churned","profile":{"displayName":"Sam","countryCode":"MT"},"next":["profile","terms"]}',
        failure: 'Expected "not-started" | "in-progress" | "finishing" | "completed"\n  at ["state"]',
      });
    }),
  );
});

const stoppedAt = DateTime.makeUnsafe("2026-10-27T08:45:00Z");

describe("pre-account-resolution fixtures, decoded with the current schemas", () => {
  it.effect("decode every stored state, giving Finishing a pending first account write", () =>
    Effect.gen(function* () {
      const states = yield* decodeStates(preAccountResolution);

      expect(states).toEqual({
        NotStarted: NotStarted.make({ reminders: "stopped" }),
        NeedsProfile: NeedsProfile.make({ startedAt, generation: second, reminders: "active" }),
        NeedsTerms: NeedsTerms.make({ profile, generation: second, reminders: "stopped" }),
        ReadyToSubmit: ReadyToSubmit.make({ profile, termsAcceptedAt, generation: second, reminders: "active" }),
        Finishing: Finishing.make({
          reminders: "active",
          profile,
          termsAcceptedAt,
          submittedAt,
          accountWrite: pendingFirstAttempt,
        }),
        Completed: Completed.make({ profile, termsAcceptedAt, submittedAt, completedAt }),
        Churned: Churned.make({
          churnedAt,
          resume: NeedsTerms.make({ profile, generation: second, reminders: "stopped" }),
        }),
      });
    }),
  );

  it.effect("decode every stored event, giving each account-write trigger the first attempt", () =>
    Effect.gen(function* () {
      const events = yield* decodeEvents(preAccountResolution);

      expect(events).toStrictEqual([
        OnboardingStarted.make({ at: startedAt }),
        RemindersStopped.make({ at: stoppedAt }),
        OnboardingResumed.make({ at: resumedAt }),
        ProfileSaved.make({ profile }),
        TermsAccepted.make({ at: termsAcceptedAt }),
        OnboardingSubmitted.make({ at: submittedAt }),
        SubmissionRepeated.make({ at: repeatedAt, attempt: firstAttempt }),
        OnboardingCompleted.make({ at: completedAt }),
        AccountWriteRechecked.make({ at: recheckedAt, attempt: firstAttempt }),
        ReminderDue.make({ stage: "1w", generation: second }),
        ChurnedEvent.make({ at: churnedAt }),
      ]);
    }),
  );

  it.effect("decode the Progress reply of every state", () =>
    Effect.gen(function* () {
      const replies = yield* decodeReplies(preAccountResolution);

      expect(replies).toEqual({
        NotStarted: { state: "not-started", next: ["profile"] },
        NeedsProfile: { state: "in-progress", next: ["profile"] },
        NeedsTerms: { state: "in-progress", profile, next: ["profile", "terms"] },
        ReadyToSubmit: { state: "in-progress", profile, termsAcceptedAt, next: ["profile", "submit"] },
        Finishing: { state: "finishing", profile, termsAcceptedAt, submittedAt, next: ["submit"] },
        Completed: { state: "completed", profile, termsAcceptedAt, submittedAt, next: [] },
        Churned: { state: "churned", profile, next: ["profile", "terms"] },
      });
    }),
  );

  it.effect("resolve or complete a stored Finishing state as its first attempt", () =>
    Effect.gen(function* () {
      const stored = yield* Schema.decodeEffect(Schema.toCodecJson(ClientOnboardingState))(
        preAccountResolution.states.Finishing,
      );

      const context = decideAt(recheckedAt);
      const decide = ClientOnboarding.definition.decide;

      const resolve = yield* decidedWith("record")(
        decide.RequireAccountResolution(
          stored,
          RequireAccountResolution.make({ userId: target, attempt: firstAttempt, reason: "missing-user" }),
          context,
        ),
      );

      expect({
        resolve,
        complete: decide.CompleteOnboarding(
          stored,
          CompleteOnboarding.make({ userId: target, attempt: firstAttempt }),
          context,
        ),
      }).toStrictEqual({
        resolve: [AccountResolutionRequired.make({ at: recheckedAt, attempt: firstAttempt, reason: "missing-user" })],
        complete: [OnboardingCompleted.make({ at: recheckedAt })],
      });
    }),
  );
});

const ProgressBeforeAccountResolution = Schema.Struct({
  state: Schema.Literals(["not-started", "in-progress", "churned", "finishing", "completed"]),
  profile: Schema.optionalKey(Profile),
  termsAcceptedAt: Schema.optionalKey(Schema.DateTimeUtc),
  submittedAt: Schema.optionalKey(Schema.DateTimeUtc),
  next: Schema.Array(Step),
});

const FinishingBeforeAccountResolution = Schema.TaggedStruct("Finishing", {
  profile: Profile,
  termsAcceptedAt: Schema.DateTimeUtc,
  submittedAt: Schema.DateTimeUtc,
});

describe("a client built before account-write outcomes", () => {
  const unwritable = Finishing.make({
    reminders: "active",
    profile,
    termsAcceptedAt,
    submittedAt,
    accountWrite: AccountWriteOutcome.cases.ResolutionRequired.make({
      attempt: firstAttempt,
      reason: "missing-user",
      at: recheckedAt,
    }),
  });

  it.effect("decodes a reply for an account that needs resolution as finishing, with no step to take", () =>
    Effect.gen(function* () {
      const sent = yield* Schema.encodeEffect(Progress.pipe(Schema.toCodecJson, Schema.fromJsonString))(
        toProgress(unwritable),
      );

      const decoded = yield* Schema.decodeEffect(
        ProgressBeforeAccountResolution.pipe(Schema.toCodecJson, Schema.fromJsonString),
      )(sent);

      expect({ sent, decoded }).toStrictEqual({
        sent:
          '{"state":"finishing","profile":{"displayName":"Sam","countryCode":"MT"},' +
          '"termsAcceptedAt":"2026-10-27T09:00:00.000Z","submittedAt":"2026-10-27T10:00:00.000Z",' +
          '"accountWrite":"resolution-required","next":[]}',
        decoded: { state: "finishing", profile, termsAcceptedAt, submittedAt, next: [] },
      });
    }),
  );

  it.effect("decodes a watched state for an account that needs resolution as its Finishing state", () =>
    Effect.gen(function* () {
      const sent = yield* Schema.encodeEffect(ClientOnboardingState.pipe(Schema.toCodecJson, Schema.fromJsonString))(
        unwritable,
      );

      const decoded = yield* Schema.decodeEffect(
        FinishingBeforeAccountResolution.pipe(Schema.toCodecJson, Schema.fromJsonString),
      )(sent);

      expect(decoded).toStrictEqual(FinishingBeforeAccountResolution.make({ profile, termsAcceptedAt, submittedAt }));
    }),
  );
});

describe("records a writer-enabled release stores, decoded by the same release with ACCOUNT_RESOLUTION unset", () => {
  const secondAttempt = nextAttempt(firstAttempt);
  const requiredAt = DateTime.makeUnsafe("2026-10-27T10:00:05Z");
  const retriedAt = DateTime.makeUnsafe("2026-10-28T09:00:00Z");
  const abandonedAt = DateTime.makeUnsafe("2026-10-29T09:00:00Z");

  const finishing = (accountWrite: AccountWriteOutcome) =>
    Finishing.make({ reminders: "active", profile, termsAcceptedAt, submittedAt, accountWrite });

  const finishingReply = { state: "finishing", profile, termsAcceptedAt, submittedAt } as const;

  it.effect("decode every stored state, event and reply", () =>
    Effect.gen(function* () {
      const states = yield* decodeStates(accountResolution);
      const events = yield* decodeEvents(accountResolution);
      const replies = yield* decodeReplies(accountResolution);
      const decoded = { states, events, replies };

      expect(decoded).toStrictEqual({
        states: {
          ResolutionRequired: finishing(
            AccountWriteOutcome.cases.ResolutionRequired.make({
              attempt: firstAttempt,
              reason: "missing-user",
              at: requiredAt,
            }),
          ),
          Retried: finishing(AccountWriteOutcome.cases.Pending.make({ attempt: secondAttempt })),
          Abandoned: finishing(
            AccountWriteOutcome.cases.Abandoned.make({
              attempt: secondAttempt,
              reason: "disallowed-status",
              at: abandonedAt,
            }),
          ),
        },
        events: [
          AccountResolutionRequired.make({ at: requiredAt, attempt: firstAttempt, reason: "missing-user" }),
          AccountWriteRetried.make({
            at: retriedAt,
            attempt: secondAttempt,
            requestId: AccountResolutionRequestId.make("retry-1"),
          }),
          SubmissionRepeated.make({ at: retriedAt, attempt: secondAttempt }),
          AccountWriteRechecked.make({ at: retriedAt, attempt: secondAttempt }),
          AccountResolutionRequired.make({ at: retriedAt, attempt: secondAttempt, reason: "disallowed-status" }),
          AccountWriteAbandoned.make({
            at: abandonedAt,
            attempt: secondAttempt,
            requestId: AccountResolutionRequestId.make("abandon-1"),
          }),
          OnboardingCompleted.make({ at: abandonedAt }),
        ],
        replies: {
          ResolutionRequired: { ...finishingReply, accountWrite: "resolution-required", next: [] },
          Retried: { ...finishingReply, accountWrite: "pending", next: ["submit"] },
          Abandoned: { ...finishingReply, accountWrite: "abandoned", next: [] },
        },
      });
    }),
  );

  it.effect("refuse every resolution command on the stored states without record authority", () =>
    Effect.gen(function* () {
      const decodeState = Schema.decodeUnknownEffect(Schema.toCodecJson(ClientOnboardingState));
      const required = yield* decodeState(accountResolution.states.ResolutionRequired);
      const retried = yield* decodeState(accountResolution.states.Retried);
      const abandoned = yield* decodeState(accountResolution.states.Abandoned);
      const context = decideAt(abandonedAt);
      const decide = ClientOnboarding.definition.decide;
      const requestId = AccountResolutionRequestId.make("operator-1");

      const refusals = yield* Effect.forEach(
        [required, retried, abandoned],
        (state) =>
          Effect.all(
            [
              Effect.flip(
                decidedWith("retry")(
                  decide.RequireAccountResolution(
                    state,
                    RequireAccountResolution.make({ userId: target, attempt: secondAttempt, reason: "missing-user" }),
                    context,
                  ),
                ),
              ),
              Effect.flip(
                decidedWith("retry")(
                  decide.RetryAccountResolution(
                    state,
                    RetryAccountResolution.make({ userId: target, attempt: firstAttempt, requestId }),
                    context,
                  ),
                ),
              ),
              Effect.flip(
                decidedWith("retry")(
                  decide.AbandonAccountResolution(
                    state,
                    AbandonAccountResolution.make({ userId: target, attempt: firstAttempt, requestId }),
                    context,
                  ),
                ),
              ),
            ],
            { concurrency: 1 },
          ).pipe(Effect.map((refusedBy) => Array.map(refusedBy, ({ _tag }) => _tag))),
        { concurrency: 1 },
      );

      const refused = ["AccountResolutionDisabled", "AccountResolutionDisabled", "AccountResolutionDisabled"];

      expect(refusals).toStrictEqual([refused, refused, refused]);
    }),
  );

  it.effect("record a maintenance retry or abandonment as the stored events, with their wire fields", () =>
    Effect.gen(function* () {
      const required = yield* Schema.decodeEffect(Schema.toCodecJson(ClientOnboardingState))(
        accountResolution.states.ResolutionRequired,
      );

      const requestId = MaintenanceRequestId.make("0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");
      const context = decideAt(retriedAt);

      const resolve = (action: "retry" | "abandon") => {
        const decision = ClientOnboarding.definition.decide.ResolveAccountResolution(
          required,
          ResolveAccountResolution.make({ userId: target, action, attempt: firstAttempt, requestId }),
          context,
        );

        return Effect.isEffect(decision)
          ? Effect.provideService(decision, AccountResolutionAuthority, "record")
          : Effect.die("ResolveAccountResolution decided without an Effect");
      };

      const retried = yield* resolve("retry");
      const abandoned = yield* resolve("abandon");
      const encodeEvent = Schema.encodeEffect(Schema.toCodecJson(Schema.Union(ClientOnboarding.definition.events)));

      const encoded = yield* Effect.forEach([...retried, ...abandoned], (event) => encodeEvent(event), {
        concurrency: 1,
      });

      const decoded = yield* decodeEvents({ ...accountResolution, events: encoded });

      const [, storedRetry, , , , storedAbandonment] = accountResolution.events;

      expect({ encoded, decoded }).toStrictEqual({
        encoded: [
          { ...storedRetry, requestId: "0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d" },
          {
            ...storedAbandonment,
            at: "2026-10-28T09:00:00.000Z",
            attempt: 1,
            requestId: "0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d",
          },
        ],
        decoded: [
          AccountWriteRetried.make({ at: retriedAt, attempt: secondAttempt, requestId }),
          AccountWriteAbandoned.make({ at: retriedAt, attempt: firstAttempt, requestId }),
        ],
      });
    }),
  );
});

describe("pre-account-case-retention fixtures, decoded with the current schemas", () => {
  const secondAttempt = nextAttempt(firstAttempt);
  const requiredAt = DateTime.makeUnsafe("2026-10-27T10:00:05Z");
  const retriedAt = DateTime.makeUnsafe("2026-10-28T09:00:00Z");
  const failedAgainAt = DateTime.makeUnsafe("2026-10-28T09:00:05Z");
  const abandonedAt = DateTime.makeUnsafe("2026-10-29T09:00:00Z");
  const closedAt = DateTime.makeUnsafe("2026-10-29T10:00:00Z");

  const finishing = (accountWrite: AccountWriteOutcome) =>
    Finishing.make({ reminders: "active", profile, termsAcceptedAt, submittedAt, accountWrite });

  const finishingReply = { state: "finishing", profile, termsAcceptedAt, submittedAt } as const;

  it.effect("decode every stored state, with no account case on Finishing or Completed", () =>
    Effect.gen(function* () {
      const states = yield* decodeStates(preAccountCaseRetention);

      expect({
        states,
        cases: Array.map(
          [states.Pending, states.ResolutionRequired, states.Retried, states.Abandoned, states.Completed],
          (state) => Predicate.hasProperty(state, "case"),
        ),
      }).toStrictEqual({
        states: {
          NotStarted: NotStarted.make({ reminders: "stopped" }),
          NeedsProfile: NeedsProfile.make({ startedAt, generation: second, reminders: "active" }),
          NeedsTerms: NeedsTerms.make({ profile, generation: second, reminders: "active" }),
          ReadyToSubmit: ReadyToSubmit.make({ profile, termsAcceptedAt, generation: second, reminders: "active" }),
          Pending: finishing(pendingFirstAttempt),
          ResolutionRequired: finishing(
            AccountWriteOutcome.cases.ResolutionRequired.make({
              attempt: firstAttempt,
              reason: "missing-user",
              at: requiredAt,
            }),
          ),
          Retried: finishing(AccountWriteOutcome.cases.Pending.make({ attempt: secondAttempt })),
          Abandoned: finishing(
            AccountWriteOutcome.cases.Abandoned.make({
              attempt: secondAttempt,
              reason: "disallowed-status",
              at: abandonedAt,
            }),
          ),
          Completed: Completed.make({ profile, termsAcceptedAt, submittedAt, completedAt: closedAt }),
          Churned: Churned.make({
            churnedAt,
            resume: NeedsTerms.make({ profile, generation: second, reminders: "stopped" }),
          }),
        },
        cases: [false, false, false, false, false],
      });
    }),
  );

  it.effect("decode every stored event", () =>
    Effect.gen(function* () {
      const events = yield* decodeEvents(preAccountCaseRetention);

      expect(events).toStrictEqual([
        OnboardingStarted.make({ at: startedAt }),
        RemindersStopped.make({ at: stoppedAt }),
        ProfileSaved.make({ profile }),
        TermsAccepted.make({ at: termsAcceptedAt }),
        OnboardingSubmitted.make({ at: submittedAt }),
        AccountResolutionRequired.make({ at: requiredAt, attempt: firstAttempt, reason: "missing-user" }),
        AccountWriteRetried.make({
          at: retriedAt,
          attempt: secondAttempt,
          requestId: AccountResolutionRequestId.make("retry-1"),
        }),
        SubmissionRepeated.make({ at: repeatedAt, attempt: secondAttempt }),
        AccountWriteRechecked.make({ at: recheckedAt, attempt: secondAttempt }),
        AccountResolutionRequired.make({ at: failedAgainAt, attempt: secondAttempt, reason: "disallowed-status" }),
        AccountWriteAbandoned.make({
          at: abandonedAt,
          attempt: secondAttempt,
          requestId: AccountResolutionRequestId.make("abandon-1"),
        }),
        OnboardingCompleted.make({ at: closedAt }),
        ReminderDue.make({ stage: "1w", generation: second }),
        ChurnedEvent.make({ at: churnedAt }),
        OnboardingResumed.make({ at: resumedAt }),
      ]);
    }),
  );

  it.effect("decode the Progress reply of every state", () =>
    Effect.gen(function* () {
      const replies = yield* decodeReplies(preAccountCaseRetention);

      expect(replies).toEqual({
        NotStarted: { state: "not-started", next: ["profile"] },
        NeedsProfile: { state: "in-progress", next: ["profile"] },
        NeedsTerms: { state: "in-progress", profile, next: ["profile", "terms"] },
        ReadyToSubmit: { state: "in-progress", profile, termsAcceptedAt, next: ["profile", "submit"] },
        Pending: { ...finishingReply, accountWrite: "pending", next: ["submit"] },
        ResolutionRequired: { ...finishingReply, accountWrite: "resolution-required", next: [] },
        Retried: { ...finishingReply, accountWrite: "pending", next: ["submit"] },
        Abandoned: { ...finishingReply, accountWrite: "abandoned", next: [] },
        Completed: { state: "completed", profile, termsAcceptedAt, submittedAt, next: [] },
        Churned: { state: "churned", profile, next: ["profile", "terms"] },
      });
    }),
  );

  it.effect("open the account case at the next permanent failure of a stored Finishing state that has none", () =>
    Effect.gen(function* () {
      const retried = yield* Schema.decodeEffect(Schema.toCodecJson(ClientOnboardingState))(
        preAccountCaseRetention.states.Retried,
      );

      const failed = ClientOnboarding.definition.evolve.AccountResolutionRequired(
        retried,
        AccountResolutionRequired.make({ at: failedAgainAt, attempt: secondAttempt, reason: "disallowed-status" }),
        {
          id: UserId.make("u-sam"),
          stream: "ClientOnboarding/u-sam",
          seq: 9,
          at: failedAgainAt,
          commandId: "require-2",
          correlationId: "require-2",
        },
      );

      expect(failed).toStrictEqual(
        Finishing.make({
          reminders: "active",
          profile,
          termsAcceptedAt,
          submittedAt,
          accountWrite: AccountWriteOutcome.cases.ResolutionRequired.make({
            attempt: secondAttempt,
            reason: "disallowed-status",
            at: failedAgainAt,
          }),
          case: AccountCase.make({ openedAt: failedAgainAt, openedSeq: AccountCaseSeq.make(9) }),
        }),
      );
    }),
  );
});

const ProgressBeforeRetention = Schema.Struct({
  state: Schema.Literals(["not-started", "in-progress", "churned", "finishing", "completed"]),
  profile: Schema.optionalKey(Profile),
  termsAcceptedAt: Schema.optionalKey(Schema.DateTimeUtc),
  submittedAt: Schema.optionalKey(Schema.DateTimeUtc),
  accountWrite: Schema.optionalKey(Schema.Literals(["pending", "resolution-required", "abandoned"])),
  next: Schema.Array(Step),
});

const StateBeforeRetention = Schema.Union([
  NotStarted,
  NeedsProfile,
  NeedsTerms,
  ReadyToSubmit,
  Schema.TaggedStruct("Finishing", {
    profile: Profile,
    termsAcceptedAt: Schema.DateTimeUtc,
    submittedAt: Schema.DateTimeUtc,
    accountWrite: StoredAccountWriteOutcome,
  }),
  Schema.TaggedStruct("Completed", {
    profile: Profile,
    termsAcceptedAt: Schema.DateTimeUtc,
    submittedAt: Schema.DateTimeUtc,
    completedAt: Schema.DateTimeUtc,
  }),
  Churned,
]);

type ClientStepRejection = StepNotAllowed | OnboardingForbidden;

const asSam = <A>(
  decision: ReadonlyArray<A> | ClientStepRejection | Effect.Effect<ReadonlyArray<A>, ClientStepRejection, CurrentActor>,
) =>
  Effect.isEffect(decision)
    ? Effect.provideService(decision, CurrentActor, { userId: "u-sam", role: "client", status: "created" })
    : Effect.die("a client step decided without an Effect");

describe("an Expired state a writer release stores, read by this release", () => {
  const expired = ClientOnboardingState.cases.Expired.make({
    reminders: "active",
    expiredAt: DateTime.makeUnsafe("2026-11-26T10:00:05Z"),
    caseOpenedAt: DateTime.makeUnsafe("2026-10-27T10:00:05Z"),
    erasedThrough: ErasedThrough.make(12),
  });

  it.effect("decodes with no profile, replies not-started with no step to take, and inspects as Expired", () =>
    Effect.gen(function* () {
      const states = yield* decodeStates(accountCaseRetention);
      const replies = yield* decodeReplies(accountCaseRetention);

      expect({
        states,
        replies,
        diagnosis: Record.map(states, (state) => diagnose(state, accountCaseTimings)._tag),
      }).toStrictEqual({
        states: { Expired: expired },
        replies: { Expired: { state: "not-started", next: [] } },
        diagnosis: { Expired: "Expired" },
      });
    }),
  );

  it.effect("is replied to a client built before retention as not-started", () =>
    Effect.gen(function* () {
      const sent = yield* Schema.encodeEffect(Progress.pipe(Schema.toCodecJson, Schema.fromJsonString))(
        toProgress(expired),
      );

      const decoded = yield* Schema.decodeEffect(
        ProgressBeforeRetention.pipe(Schema.toCodecJson, Schema.fromJsonString),
      )(sent);

      expect({ sent, decoded }).toStrictEqual({
        sent: '{"state":"not-started","next":[]}',
        decoded: { state: "not-started", next: [] },
      });
    }),
  );

  it.effect(
    "fails the state decode of a Worker or a watching tab built before retention, so rollback stops here and this www-app deploys before any release stores Expired",
    () =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(
          Schema.decodeEffect(Schema.toCodecJson(StateBeforeRetention))(accountCaseRetention.states.Expired, {
            reportInput: true,
          }),
        );

        const { input } = failure.issue;

        expect({
          issue: failure.issue._tag,
          refused: Predicate.hasProperty(input, "_tag") ? input._tag : input,
        }).toStrictEqual({ issue: "AnyOf", refused: "Expired" });
      }),
  );

  it.effect("refuses each step that would change progress, records a stop, and nothing for any other command", () =>
    Effect.gen(function* () {
      const decide = ClientOnboarding.definition.decide;
      const context = decideAt(resumedAt);
      const requestId = AccountResolutionRequestId.make("operator-1");
      const refusal = (step: Step) => StepNotAllowed.make({ step, progress: { state: "not-started", next: [] } });

      const steps = yield* Effect.all(
        {
          start: asSam(decide.StartOnboarding(expired, StartOnboarding.make({ userId: target }), context)),
          stop: asSam(decide.StopReminders(expired, StopReminders.make({ userId: target }), context)),
          profile: Effect.flip(
            asSam(decide.SaveProfile(expired, SaveProfile.make({ userId: target, profile }), context)),
          ),
          terms: Effect.flip(asSam(decide.AcceptTerms(expired, AcceptTerms.make({ userId: target }), context))),
          submit: Effect.flip(asSam(decide.Submit(expired, Submit.make({ userId: target }), context))),
        },
        { concurrency: 1 },
      );

      const resolutions = yield* Effect.all(
        {
          require: decidedWith("record")(
            decide.RequireAccountResolution(
              expired,
              RequireAccountResolution.make({ userId: target, attempt: firstAttempt, reason: "missing-user" }),
              context,
            ),
          ),
          retry: decidedWith("record")(
            decide.RetryAccountResolution(
              expired,
              RetryAccountResolution.make({ userId: target, attempt: firstAttempt, requestId }),
              context,
            ),
          ),
          abandon: decidedWith("record")(
            decide.AbandonAccountResolution(
              expired,
              AbandonAccountResolution.make({ userId: target, attempt: firstAttempt, requestId }),
              context,
            ),
          ),
        },
        { concurrency: 1 },
      );

      const maintenance = decide.ResolveAccountResolution(
        expired,
        ResolveAccountResolution.make({
          userId: target,
          action: "retry",
          attempt: firstAttempt,
          requestId: MaintenanceRequestId.make("0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d"),
        }),
        context,
      );

      const refusedMaintenance = yield* Effect.flip(
        Effect.isEffect(maintenance)
          ? Effect.provideService(maintenance, AccountResolutionAuthority, "record")
          : Effect.die("ResolveAccountResolution decided without an Effect"),
      );

      expect({
        steps,
        resolutions,
        scheduled: {
          complete: decide.CompleteOnboarding(
            expired,
            CompleteOnboarding.make({ userId: target, attempt: firstAttempt }),
            context,
          ),
          recheck: decide.RecheckAccountWrite(expired, RecheckAccountWrite.make({ userId: target }), context),
          remind: decide.RemindClient(
            expired,
            RemindClient.make({ userId: target, stage: "1w", generation: second }),
            context,
          ),
          churn: decide.ChurnClient(expired, ChurnClient.make({ userId: target, generation: second }), context),
        },
        maintenance: refusedMaintenance,
      }).toStrictEqual({
        steps: {
          start: [],
          stop: [RemindersStopped.make({ at: resumedAt })],
          profile: refusal("profile"),
          terms: refusal("terms"),
          submit: refusal("submit"),
        },
        resolutions: { require: [], retry: [], abandon: [] },
        scheduled: { complete: [], recheck: [], remind: [], churn: [] },
        maintenance: MaintenanceNotApplicable.make({}),
      });
    }),
  );
});

describe("account case timer events a writer release stores", () => {
  const openedAt = DateTime.makeUnsafe("2026-10-27T10:00:05Z");
  const openedSeq = AccountCaseSeq.make(4);
  const expiredAt = DateTime.makeUnsafe("2026-11-26T10:00:05Z");

  it.effect("decode with this release", () =>
    Effect.gen(function* () {
      const events = yield* decodeEvents(accountCaseTimers);

      expect(events).toStrictEqual([
        AccountCaseReviewDue.make({ stage: "review", openedSeq, openedAt }),
        AccountCaseReviewDue.make({ stage: "final-notice", openedSeq, openedAt }),
        AccountCaseExpired.make({ at: expiredAt, openedSeq, openedAt, outcome: "unresolved" }),
        AccountCaseExpired.make({ at: expiredAt, openedSeq, openedAt, outcome: "resolved" }),
      ]);
    }),
  );

  it.effect("leave stored review and expiry jobs that this release refuses, because they name no userId", () =>
    Effect.gen(function* () {
      const refused = yield* refuseCommands(accountCaseTimers);

      expect(refused).toStrictEqual([
        { refused: "ReviewAccountCase", message: missingUserId },
        { refused: "ReviewAccountCase", message: missingUserId },
        { refused: "ExpireAccountCase", message: missingUserId },
      ]);
    }),
  );

  it.effect("fail the event decode of a release built before the timers, so rollback stops at this release", () =>
    Effect.gen(function* () {
      const EventBeforeTimers = Schema.Union(
        Array.filter(
          ClientOnboarding.definition.events,
          (event) => event !== AccountCaseReviewDue && event !== AccountCaseExpired,
        ),
      );

      const refused = yield* Effect.forEach(
        accountCaseTimers.events,
        (event) =>
          Effect.flip(Schema.decodeEffect(Schema.toCodecJson(EventBeforeTimers))(event, { reportInput: true })),
        { concurrency: 1 },
      );

      expect(
        Array.map(refused, ({ issue }) => ({
          issue: issue._tag,
          refused: Predicate.hasProperty(issue.input, "_tag") ? issue.input._tag : issue.input,
        })),
      ).toStrictEqual([
        { issue: "AnyOf", refused: "AccountCaseReviewDue" },
        { issue: "AnyOf", refused: "AccountCaseReviewDue" },
        { issue: "AnyOf", refused: "AccountCaseExpired" },
        { issue: "AnyOf", refused: "AccountCaseExpired" },
      ]);
    }),
  );
});

describe("case erasure records a writer release stores", () => {
  const openedAt = DateTime.makeUnsafe("2026-10-27T10:00:05Z");
  const expiredAt = DateTime.makeUnsafe("2026-11-26T10:00:05Z");
  const erasedAt = DateTime.makeUnsafe("2026-11-26T10:00:06Z");
  const through = ErasedThrough.make(8);

  it.effect(
    "decode with this release, keeping a stopped reminder preference on Finishing and Expired, but not the job",
    () =>
      Effect.gen(function* () {
        const states = yield* decodeStates(caseErasure);
        const events = yield* decodeEvents(caseErasure);
        const commands = yield* refuseCommands(caseErasure);

        expect({ states, events, commands }).toStrictEqual({
          states: {
            Finishing: Finishing.make({
              profile,
              termsAcceptedAt,
              submittedAt,
              accountWrite: AccountWriteOutcome.cases.ResolutionRequired.make({
                attempt: firstAttempt,
                reason: "missing-user",
                at: openedAt,
              }),
              case: AccountCase.make({ openedAt, openedSeq: AccountCaseSeq.make(5) }),
              reminders: "stopped",
            }),
            Expired: ClientOnboardingState.cases.Expired.make({
              expiredAt,
              caseOpenedAt: openedAt,
              erasedThrough: through,
              reminders: "stopped",
            }),
          },
          events: [CaseErased.make({ at: erasedAt, through })],
          commands: [{ refused: "ConfirmCaseErased", message: missingUserId }],
        });
      }),
  );

  it.effect("start the stored Expired workflow over with its stopped preference once its erase is confirmed", () =>
    Effect.gen(function* () {
      const { Expired: expired } = yield* decodeStates(caseErasure);
      const [erased] = yield* decodeEvents(caseErasure);

      const restarted =
        expired !== undefined && Predicate.isTagged(erased, "CaseErased")
          ? ClientOnboarding.definition.evolve.CaseErased(expired, erased, {
              id: UserId.make("u-sam"),
              stream: "ClientOnboarding/u-sam",
              seq: 9,
              at: erasedAt,
              commandId: "confirm-erased",
              correlationId: "confirm-erased",
            })
          : undefined;

      expect(restarted).toStrictEqual(NotStarted.make({ reminders: "stopped" }));
    }),
  );

  it.effect("fail the event decode of a release built before the erasure, so rollback stops at this release", () =>
    Effect.gen(function* () {
      const EventBeforeErasure = Schema.Union(
        Array.filter(ClientOnboarding.definition.events, (event) => event !== CaseErased),
      );

      const refused = yield* Effect.forEach(
        caseErasure.events,
        (event) =>
          Effect.flip(Schema.decodeEffect(Schema.toCodecJson(EventBeforeErasure))(event, { reportInput: true })),
        { concurrency: 1 },
      );

      expect(
        Array.map(refused, ({ issue }) => ({
          issue: issue._tag,
          refused: Predicate.hasProperty(issue.input, "_tag") ? issue.input._tag : issue.input,
        })),
      ).toStrictEqual([{ issue: "AnyOf", refused: "CaseErased" }]);
    }),
  );
});

const refusedTags = (failures: ReadonlyArray<Schema.SchemaError>) =>
  Array.map(failures, ({ issue }) => ({
    issue: issue._tag,
    refused: Predicate.hasProperty(issue.input, "_tag") ? issue.input._tag : issue.input,
  }));

describe("pre-account-deletion fixtures, decoded with the current schemas", () => {
  const generation = Generation.make(4);
  const openedSeq = AccountCaseSeq.make(6);
  const openedAt = DateTime.makeUnsafe("2026-10-27T10:00:05Z");
  const closedAt = DateTime.makeUnsafe("2026-10-29T10:00:00Z");
  const expiredAt = DateTime.makeUnsafe("2026-11-26T10:00:05Z");
  const deletedAt = DateTime.makeUnsafe("2026-12-02T09:00:00Z");
  const accountCase = AccountCase.make({ openedAt, openedSeq });
  const secondAttempt = nextAttempt(firstAttempt);
  const finished = { profile, termsAcceptedAt, submittedAt };
  const finishedReply = { state: "finishing", profile, termsAcceptedAt, submittedAt } as const;
  const completedReply = { state: "completed", profile, termsAcceptedAt, submittedAt, next: [] } as const;
  const readyToSubmit = ReadyToSubmit.make({ profile, termsAcceptedAt, generation, reminders: "stopped" });

  const envelope = (seq: number) => ({
    id: UserId.make("u-sam"),
    stream: "ClientOnboarding/u-sam",
    seq,
    at: deletedAt,
    commandId: `command-${seq}`,
    correlationId: `command-${seq}`,
  });

  it.effect("decode every stored state", () =>
    Effect.gen(function* () {
      const states = yield* decodeStates(preAccountDeletion);

      expect(states).toStrictEqual({
        NotStarted: NotStarted.make({ reminders: "stopped" }),
        NeedsProfile: NeedsProfile.make({ startedAt, generation, reminders: "active" }),
        NeedsTerms: NeedsTerms.make({ profile, generation, reminders: "active" }),
        ReadyToSubmit: readyToSubmit,
        Pending: Finishing.make({ ...finished, accountWrite: pendingFirstAttempt, reminders: "active" }),
        ResolutionRequired: Finishing.make({
          ...finished,
          accountWrite: AccountWriteOutcome.cases.ResolutionRequired.make({
            attempt: secondAttempt,
            reason: "missing-user",
            at: openedAt,
          }),
          case: accountCase,
          reminders: "stopped",
        }),
        Abandoned: Finishing.make({
          ...finished,
          accountWrite: AccountWriteOutcome.cases.Abandoned.make({
            attempt: secondAttempt,
            reason: "disallowed-status",
            at: openedAt,
          }),
          case: accountCase,
          reminders: "active",
        }),
        Completed: Completed.make({ ...finished, completedAt: closedAt }),
        CompletedWithCase: Completed.make({ ...finished, completedAt: closedAt, case: accountCase }),
        Churned: Churned.make({ churnedAt, resume: readyToSubmit }),
        Expired: ClientOnboardingState.cases.Expired.make({
          expiredAt,
          caseOpenedAt: openedAt,
          erasedThrough: ErasedThrough.make(9),
          reminders: "stopped",
        }),
      });
    }),
  );

  it.effect("decode every stored event, and refuse every scheduled job, which names no userId", () =>
    Effect.gen(function* () {
      const events = yield* decodeEvents(preAccountDeletion);
      const commands = yield* refuseCommands(preAccountDeletion);

      expect({ events, commands }).toStrictEqual({
        events: [
          OnboardingStarted.make({ at: startedAt }),
          ProfileSaved.make({ profile }),
          TermsAccepted.make({ at: termsAcceptedAt }),
          OnboardingSubmitted.make({ at: submittedAt }),
          SubmissionRepeated.make({ at: submittedAt, attempt: firstAttempt }),
          AccountWriteRechecked.make({ at: submittedAt, attempt: firstAttempt }),
          AccountResolutionRequired.make({ at: openedAt, attempt: firstAttempt, reason: "missing-user" }),
          AccountWriteRetried.make({
            at: openedAt,
            attempt: secondAttempt,
            requestId: AccountResolutionRequestId.make("retry-1"),
          }),
          AccountWriteAbandoned.make({
            at: openedAt,
            attempt: secondAttempt,
            requestId: AccountResolutionRequestId.make("abandon-1"),
          }),
          OnboardingCompleted.make({ at: closedAt }),
          ReminderDue.make({ stage: "1m", generation }),
          ChurnedEvent.make({ at: churnedAt }),
          OnboardingResumed.make({ at: churnedAt }),
          RemindersStopped.make({ at: churnedAt }),
          AccountCaseReviewDue.make({ stage: "final-notice", openedSeq, openedAt }),
          AccountCaseExpired.make({ at: expiredAt, openedSeq, openedAt, outcome: "unresolved" }),
          CaseErased.make({ at: expiredAt, through: ErasedThrough.make(9) }),
        ],
        commands: [
          { refused: "RecheckAccountWrite", message: missingUserId },
          { refused: "RemindClient", message: missingUserId },
          { refused: "ChurnClient", message: missingUserId },
          { refused: "ReviewAccountCase", message: missingUserId },
          { refused: "ExpireAccountCase", message: missingUserId },
        ],
      });
    }),
  );

  it.effect("decode the Progress reply of every state", () =>
    Effect.gen(function* () {
      const replies = yield* decodeReplies(preAccountDeletion);

      expect(replies).toEqual({
        NotStarted: { state: "not-started", next: ["profile"] },
        NeedsProfile: { state: "in-progress", next: ["profile"] },
        NeedsTerms: { state: "in-progress", profile, next: ["profile", "terms"] },
        ReadyToSubmit: { state: "in-progress", profile, termsAcceptedAt, next: ["profile", "submit"] },
        Pending: { ...finishedReply, accountWrite: "pending", next: ["submit"] },
        ResolutionRequired: { ...finishedReply, accountWrite: "resolution-required", next: [] },
        Abandoned: { ...finishedReply, accountWrite: "abandoned", next: [] },
        Completed: completedReply,
        CompletedWithCase: completedReply,
        Churned: { state: "churned", profile, termsAcceptedAt, next: ["profile", "submit"] },
        Expired: { state: "not-started", next: [] },
      });
    }),
  );

  it.effect(
    "delete every stored state, and expire each stored incomplete or churned one, to a state without a profile",
    () =>
      Effect.gen(function* () {
        const states = yield* decodeStates(preAccountDeletion);
        const { evolve } = ClientOnboarding.definition;

        const deleted = Record.map(states, (state) =>
          evolve.AccountDeletionRequested(state, AccountDeletionRequested.make({ at: deletedAt }), envelope(12)),
        );

        const expired = Record.map(
          Record.filter(states, (state) =>
            ["NeedsProfile", "NeedsTerms", "ReadyToSubmit", "Churned"].includes(state._tag),
          ),
          (state) => evolve.WorkflowExpired(state, WorkflowExpired.make({ generation, at: deletedAt }), envelope(12)),
        );

        const tombstone = ClientOnboardingState.cases.Deleted.make({
          requestedAt: deletedAt,
          erasedThrough: ErasedThrough.make(12),
        });

        expect({ deleted, expired }).toStrictEqual({
          deleted: Record.map(states, () => tombstone),
          expired: {
            NeedsProfile: NotStarted.make({ reminders: "active" }),
            NeedsTerms: NotStarted.make({ reminders: "active" }),
            ReadyToSubmit: NotStarted.make({ reminders: "stopped" }),
            Churned: NotStarted.make({ reminders: "stopped" }),
          },
        });
      }),
  );
});

describe("account deletion and workflow expiry records a writer release stores", () => {
  const requestedAt = DateTime.makeUnsafe("2026-11-02T09:00:00Z");
  const generation = Generation.make(4);

  it.effect(
    "decode with this release but the job, reply not-started with no step to take, and inspect as Deleted",
    () =>
      Effect.gen(function* () {
        const states = yield* decodeStates(accountDeletion);
        const events = yield* decodeEvents(accountDeletion);
        const commands = yield* refuseCommands(accountDeletion);
        const replies = yield* decodeReplies(accountDeletion);

        expect({
          states,
          events,
          commands,
          replies,
          progress: Record.map(states, toProgress),
          diagnosis: Record.map(states, (state) => diagnose(state, accountCaseTimings)._tag),
        }).toStrictEqual({
          states: {
            Deleted: ClientOnboardingState.cases.Deleted.make({ requestedAt, erasedThrough: ErasedThrough.make(7) }),
          },
          events: [
            AccountDeletionRequested.make({ at: requestedAt }),
            WorkflowExpired.make({ generation, at: DateTime.makeUnsafe("2027-01-27T09:00:00Z") }),
          ],
          commands: [{ refused: "ExpireWorkflow", message: missingUserId }],
          replies: { Deleted: { state: "not-started", next: [] } },
          progress: { Deleted: { state: "not-started", next: [] } },
          diagnosis: { Deleted: "Deleted" },
        });
      }),
  );

  it.effect(
    "fail the state, event and job decode of a release built before them, so rollback stops at this release and this www-app and CLI deploy before any release stores them",
    () =>
      Effect.gen(function* () {
        const StateBeforeDeletion = Schema.Union(
          Array.filter(
            Record.values(ClientOnboardingState.cases),
            (member) => member !== ClientOnboardingState.cases.Deleted,
          ),
        );

        const EventBeforeDeletion = Schema.Union(
          Array.filter(
            ClientOnboarding.definition.events,
            (event) => event !== AccountDeletionRequested && event !== WorkflowExpired,
          ),
        );

        const CommandBeforeDeletion = Schema.Union(
          Array.filter(
            ClientOnboarding.definition.commands,
            (command) => command !== ExpireWorkflow && command !== DeleteAccount,
          ),
        );

        const states = yield* Effect.forEach(
          Record.values(accountDeletion.states),
          (state) =>
            Effect.flip(Schema.decodeEffect(Schema.toCodecJson(StateBeforeDeletion))(state, { reportInput: true })),
          { concurrency: 1 },
        );

        const events = yield* Effect.forEach(
          accountDeletion.events,
          (event) =>
            Effect.flip(Schema.decodeEffect(Schema.toCodecJson(EventBeforeDeletion))(event, { reportInput: true })),
          { concurrency: 1 },
        );

        const commands = yield* Effect.forEach(
          accountDeletion.commands,
          (command) =>
            Effect.flip(Schema.decodeEffect(Schema.toCodecJson(CommandBeforeDeletion))(command, { reportInput: true })),
          { concurrency: 1 },
        );

        expect({
          states: refusedTags(states),
          events: refusedTags(events),
          commands: refusedTags(commands),
        }).toStrictEqual({
          states: [{ issue: "AnyOf", refused: "Deleted" }],
          events: [
            { issue: "AnyOf", refused: "AccountDeletionRequested" },
            { issue: "AnyOf", refused: "WorkflowExpired" },
          ],
          commands: [{ issue: "AnyOf", refused: "ExpireWorkflow" }],
        });
      }),
  );
});

describe("scheduled jobs a beta.88 release stores", () => {
  const generation = Generation.make(4);
  const openedSeq = AccountCaseSeq.make(6);

  it.effect("decode with this release, each naming its workflow in userId", () =>
    Effect.gen(function* () {
      const commands = yield* decodeCommands(keyedCommands);

      expect(commands).toStrictEqual([
        RecheckAccountWrite.make({ userId: target }),
        RemindClient.make({ userId: target, stage: "12h", generation }),
        ChurnClient.make({ userId: target, generation }),
        ExpireWorkflow.make({ userId: target, generation }),
        ReviewAccountCase.make({ userId: target, stage: "review", openedSeq }),
        ExpireAccountCase.make({ userId: target, openedSeq }),
      ]);
    }),
  );
});
