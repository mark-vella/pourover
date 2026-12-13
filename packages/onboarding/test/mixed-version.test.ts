import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";

import { describe, expect, it } from "@effect/vitest";

import { AbandonAccountResolution, AccountWriteAbandoned } from "../src/Client/AbandonAccountResolution.command.ts";
import { AcceptTerms, TermsAccepted } from "../src/Client/AcceptTerms.command.ts";
import * as AccountCase from "../src/Client/AccountCase.ts";
import {
  type AccountResolution,
  AccountResolutionAuthority,
} from "../src/Client/AccountResolutionAuthority.context.ts";
import type { AccountResolutionDisabled } from "../src/Client/AccountResolutionDisabled.rejection.ts";
import * as AccountWriteOutcome from "../src/Client/AccountWriteOutcome.ts";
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
import * as Submit from "../src/Client/Submit.command.ts";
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
import * as ReleaseFixtures from "./ReleaseFixtures.ts";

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
      const states = yield* ReleaseFixtures.decodeStates(preStartOnboarding);

      expect(states).toEqual({
        NotStarted: ClientOnboardingState.cases.NotStarted.make({ reminders: "active" }),
        NeedsTerms: ClientOnboardingState.cases.NeedsTerms.make({
          profile,
          generation: noGeneration,
          reminders: "active",
        }),
        ReadyToSubmit: ClientOnboardingState.cases.ReadyToSubmit.make({
          profile,
          termsAcceptedAt,
          generation: noGeneration,
          reminders: "active",
        }),
        Finishing: ClientOnboardingState.cases.Finishing.make({
          reminders: "active",
          profile,
          termsAcceptedAt,
          submittedAt,
          accountWrite: AccountWriteOutcome.pendingFirstAttempt,
        }),
        Completed: ClientOnboardingState.cases.Completed.make({ profile, termsAcceptedAt, submittedAt, completedAt }),
      });
    }),
  );

  it.effect("decode every stored event", () =>
    Effect.gen(function* () {
      const events = yield* ReleaseFixtures.decodeEvents(preStartOnboarding);

      expect(events).toStrictEqual([
        ProfileSaved.make({ profile }),
        TermsAccepted.make({ at: termsAcceptedAt }),
        Submit.OnboardingSubmitted.make({ at: submittedAt }),
        Submit.SubmissionRepeated.make({ at: repeatedAt, attempt: AccountWriteOutcome.firstAttempt }),
        OnboardingCompleted.make({ at: completedAt }),
        AccountWriteRechecked.make({ at: recheckedAt, attempt: AccountWriteOutcome.firstAttempt }),
      ]);
    }),
  );

  it.effect("decode the Progress reply of every state", () =>
    Effect.gen(function* () {
      const replies = yield* ReleaseFixtures.decodeReplies(preStartOnboarding);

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
      const states = yield* ReleaseFixtures.decodeStates(preReminders);

      expect(states).toEqual({
        NotStarted: ClientOnboardingState.cases.NotStarted.make({ reminders: "active" }),
        NeedsProfile: ClientOnboardingState.cases.NeedsProfile.make({
          startedAt,
          generation: noGeneration,
          reminders: "active",
        }),
        NeedsTerms: ClientOnboardingState.cases.NeedsTerms.make({
          profile,
          generation: noGeneration,
          reminders: "active",
        }),
        ReadyToSubmit: ClientOnboardingState.cases.ReadyToSubmit.make({
          profile,
          termsAcceptedAt,
          generation: noGeneration,
          reminders: "active",
        }),
        Finishing: ClientOnboardingState.cases.Finishing.make({
          reminders: "active",
          profile,
          termsAcceptedAt,
          submittedAt,
          accountWrite: AccountWriteOutcome.pendingFirstAttempt,
        }),
        Completed: ClientOnboardingState.cases.Completed.make({ profile, termsAcceptedAt, submittedAt, completedAt }),
      });
    }),
  );

  it.effect("remind no stored state when the first generation's timer fires", () =>
    Effect.gen(function* () {
      const states = yield* ReleaseFixtures.decodeStates(preReminders);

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
      const events = yield* ReleaseFixtures.decodeEvents(preReminders);

      expect(events).toStrictEqual([
        OnboardingStarted.make({ at: startedAt }),
        ProfileSaved.make({ profile }),
        TermsAccepted.make({ at: termsAcceptedAt }),
        Submit.OnboardingSubmitted.make({ at: submittedAt }),
        Submit.SubmissionRepeated.make({ at: repeatedAt, attempt: AccountWriteOutcome.firstAttempt }),
        OnboardingCompleted.make({ at: completedAt }),
        AccountWriteRechecked.make({ at: recheckedAt, attempt: AccountWriteOutcome.firstAttempt }),
      ]);
    }),
  );

  it.effect("decode the Progress reply of every state", () =>
    Effect.gen(function* () {
      const replies = yield* ReleaseFixtures.decodeReplies(preReminders);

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
      const states = yield* ReleaseFixtures.decodeStates(preReminderMail);

      expect(states).toEqual({
        NotStarted: ClientOnboardingState.cases.NotStarted.make({ reminders: "active" }),
        NeedsProfile: ClientOnboardingState.cases.NeedsProfile.make({
          startedAt,
          generation: second,
          reminders: "active",
        }),
        NeedsTerms: ClientOnboardingState.cases.NeedsTerms.make({ profile, generation: second, reminders: "active" }),
        ReadyToSubmit: ClientOnboardingState.cases.ReadyToSubmit.make({
          profile,
          termsAcceptedAt,
          generation: second,
          reminders: "active",
        }),
        Finishing: ClientOnboardingState.cases.Finishing.make({
          reminders: "active",
          profile,
          termsAcceptedAt,
          submittedAt,
          accountWrite: AccountWriteOutcome.pendingFirstAttempt,
        }),
        Completed: ClientOnboardingState.cases.Completed.make({ profile, termsAcceptedAt, submittedAt, completedAt }),
        Churned: ClientOnboardingState.cases.Churned.make({
          churnedAt,
          resume: ClientOnboardingState.cases.NeedsTerms.make({ profile, generation: second, reminders: "active" }),
        }),
      });
    }),
  );

  it.effect("remind and churn each stored incomplete state for its own generation", () =>
    Effect.gen(function* () {
      const states = yield* ReleaseFixtures.decodeStates(preReminderMail);

      const remind = RemindClient.make({ userId: target, stage: "1w", generation: second });
      const churn = ChurnClient.make({ userId: target, generation: second });
      const context = decideAt(churnedAt);
      const { decide } = ClientOnboarding.definition;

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
      const events = yield* ReleaseFixtures.decodeEvents(preReminderMail);

      expect(events).toStrictEqual([
        OnboardingStarted.make({ at: startedAt }),
        OnboardingResumed.make({ at: resumedAt }),
        ProfileSaved.make({ profile }),
        TermsAccepted.make({ at: termsAcceptedAt }),
        Submit.OnboardingSubmitted.make({ at: submittedAt }),
        Submit.SubmissionRepeated.make({ at: repeatedAt, attempt: AccountWriteOutcome.firstAttempt }),
        OnboardingCompleted.make({ at: completedAt }),
        AccountWriteRechecked.make({ at: recheckedAt, attempt: AccountWriteOutcome.firstAttempt }),
        ReminderDue.make({ stage: "1w", generation: second }),
        ChurnedEvent.make({ at: churnedAt }),
      ]);
    }),
  );

  it.effect("decode the Progress reply of every state", () =>
    Effect.gen(function* () {
      const replies = yield* ReleaseFixtures.decodeReplies(preReminderMail);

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

  const resume = ClientOnboardingState.cases.NeedsTerms.make({
    profile: longProfile,
    generation: second,
    reminders: "active",
  });

  it.effect("decode every stored state with a display name longer than new input may be", () =>
    Effect.gen(function* () {
      const states = yield* ReleaseFixtures.decodeStates(preDisplayNameLimit);

      expect(states).toEqual({
        NeedsTerms: resume,
        ReadyToSubmit: ClientOnboardingState.cases.ReadyToSubmit.make({
          profile: longProfile,
          termsAcceptedAt,
          generation: second,
          reminders: "active",
        }),
        Finishing: ClientOnboardingState.cases.Finishing.make({
          reminders: "active",
          profile: longProfile,
          termsAcceptedAt,
          submittedAt,
          accountWrite: AccountWriteOutcome.pendingFirstAttempt,
        }),
        Completed: ClientOnboardingState.cases.Completed.make({
          profile: longProfile,
          termsAcceptedAt,
          submittedAt,
          completedAt,
        }),
        Churned: ClientOnboardingState.cases.Churned.make({ churnedAt, resume }),
      });
    }),
  );

  it.effect("decode the stored ProfileSaved event", () =>
    Effect.gen(function* () {
      const events = yield* ReleaseFixtures.decodeEvents(preDisplayNameLimit);

      expect(events).toStrictEqual([ProfileSaved.make({ profile: longProfile })]);
    }),
  );

  it.effect("decode the Progress reply of every state", () =>
    Effect.gen(function* () {
      const replies = yield* ReleaseFixtures.decodeReplies(preDisplayNameLimit);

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
      const failure = yield* Function.pipe(longProfile, Schema.decodeEffect(ProfileInput), Effect.flip);

      expect(failure.message).toBe('Expected a string with at most 64 code points\n  at ["displayName"]');
    }),
  );
});

const ProgressBeforeReminders = Schema.Struct({
  state: Schema.Literals(["not-started", "in-progress", "finishing", "completed"]),
  profile: Profile.pipe(Schema.optionalKey),
  termsAcceptedAt: Schema.DateTimeUtc.pipe(Schema.optionalKey),
  submittedAt: Schema.DateTimeUtc.pipe(Schema.optionalKey),
  next: Schema.Array(Step),
});

describe("a client built before reminders reading a churned reply", () => {
  it.effect("cannot decode it, so its call fails instead of showing a state it does not know", () =>
    Effect.gen(function* () {
      const churned = ClientOnboardingState.cases.Churned.make({
        churnedAt: completedAt,
        resume: ClientOnboardingState.cases.NeedsTerms.make({
          profile,
          generation: Generation.make(1),
          reminders: "active",
        }),
      });

      const sent = yield* Function.pipe(
        toProgress(churned),
        Schema.encodeEffect(Progress.pipe(Schema.toCodecJson, Schema.fromJsonString)),
      );

      const failure = yield* Function.pipe(
        sent,
        Schema.decodeEffect(ProgressBeforeReminders.pipe(Schema.toCodecJson, Schema.fromJsonString)),
        Effect.flip,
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
      const states = yield* ReleaseFixtures.decodeStates(preAccountResolution);

      expect(states).toEqual({
        NotStarted: ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }),
        NeedsProfile: ClientOnboardingState.cases.NeedsProfile.make({
          startedAt,
          generation: second,
          reminders: "active",
        }),
        NeedsTerms: ClientOnboardingState.cases.NeedsTerms.make({ profile, generation: second, reminders: "stopped" }),
        ReadyToSubmit: ClientOnboardingState.cases.ReadyToSubmit.make({
          profile,
          termsAcceptedAt,
          generation: second,
          reminders: "active",
        }),
        Finishing: ClientOnboardingState.cases.Finishing.make({
          reminders: "active",
          profile,
          termsAcceptedAt,
          submittedAt,
          accountWrite: AccountWriteOutcome.pendingFirstAttempt,
        }),
        Completed: ClientOnboardingState.cases.Completed.make({ profile, termsAcceptedAt, submittedAt, completedAt }),
        Churned: ClientOnboardingState.cases.Churned.make({
          churnedAt,
          resume: ClientOnboardingState.cases.NeedsTerms.make({ profile, generation: second, reminders: "stopped" }),
        }),
      });
    }),
  );

  it.effect("decode every stored event, giving each account-write trigger the first attempt", () =>
    Effect.gen(function* () {
      const events = yield* ReleaseFixtures.decodeEvents(preAccountResolution);

      expect(events).toStrictEqual([
        OnboardingStarted.make({ at: startedAt }),
        RemindersStopped.make({ at: stoppedAt }),
        OnboardingResumed.make({ at: resumedAt }),
        ProfileSaved.make({ profile }),
        TermsAccepted.make({ at: termsAcceptedAt }),
        Submit.OnboardingSubmitted.make({ at: submittedAt }),
        Submit.SubmissionRepeated.make({ at: repeatedAt, attempt: AccountWriteOutcome.firstAttempt }),
        OnboardingCompleted.make({ at: completedAt }),
        AccountWriteRechecked.make({ at: recheckedAt, attempt: AccountWriteOutcome.firstAttempt }),
        ReminderDue.make({ stage: "1w", generation: second }),
        ChurnedEvent.make({ at: churnedAt }),
      ]);
    }),
  );

  it.effect("decode the Progress reply of every state", () =>
    Effect.gen(function* () {
      const replies = yield* ReleaseFixtures.decodeReplies(preAccountResolution);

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
      const stored = yield* Function.pipe(
        preAccountResolution.states.Finishing,
        Schema.decodeEffect(Schema.toCodecJson(ClientOnboardingState)),
      );

      const context = decideAt(recheckedAt);
      const { decide } = ClientOnboarding.definition;

      const resolve = yield* decidedWith("record")(
        decide.RequireAccountResolution(
          stored,
          RequireAccountResolution.make({
            userId: target,
            attempt: AccountWriteOutcome.firstAttempt,
            reason: "missing-user",
          }),
          context,
        ),
      );

      expect({
        resolve,
        complete: decide.CompleteOnboarding(
          stored,
          CompleteOnboarding.make({ userId: target, attempt: AccountWriteOutcome.firstAttempt }),
          context,
        ),
      }).toStrictEqual({
        resolve: [
          AccountResolutionRequired.make({
            at: recheckedAt,
            attempt: AccountWriteOutcome.firstAttempt,
            reason: "missing-user",
          }),
        ],
        complete: [OnboardingCompleted.make({ at: recheckedAt })],
      });
    }),
  );
});

const ProgressBeforeAccountResolution = Schema.Struct({
  state: Schema.Literals(["not-started", "in-progress", "churned", "finishing", "completed"]),
  profile: Profile.pipe(Schema.optionalKey),
  termsAcceptedAt: Schema.DateTimeUtc.pipe(Schema.optionalKey),
  submittedAt: Schema.DateTimeUtc.pipe(Schema.optionalKey),
  next: Schema.Array(Step),
});

const FinishingBeforeAccountResolution = Schema.TaggedStruct("Finishing", {
  profile: Profile,
  termsAcceptedAt: Schema.DateTimeUtc,
  submittedAt: Schema.DateTimeUtc,
});

describe("a client built before account-write outcomes", () => {
  const unwritable = ClientOnboardingState.cases.Finishing.make({
    reminders: "active",
    profile,
    termsAcceptedAt,
    submittedAt,
    accountWrite: AccountWriteOutcome.AccountWriteOutcome.cases.ResolutionRequired.make({
      attempt: AccountWriteOutcome.firstAttempt,
      reason: "missing-user",
      at: recheckedAt,
    }),
  });

  it.effect("decodes a reply for an account that needs resolution as finishing, with no step to take", () =>
    Effect.gen(function* () {
      const sent = yield* Function.pipe(
        toProgress(unwritable),
        Schema.encodeEffect(Progress.pipe(Schema.toCodecJson, Schema.fromJsonString)),
      );

      const decoded = yield* Function.pipe(
        sent,
        Schema.decodeEffect(ProgressBeforeAccountResolution.pipe(Schema.toCodecJson, Schema.fromJsonString)),
      );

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
      const sent = yield* Function.pipe(
        unwritable,
        Schema.encodeEffect(ClientOnboardingState.pipe(Schema.toCodecJson, Schema.fromJsonString)),
      );

      const decoded = yield* Function.pipe(
        sent,
        Schema.decodeEffect(FinishingBeforeAccountResolution.pipe(Schema.toCodecJson, Schema.fromJsonString)),
      );

      expect(decoded).toStrictEqual(FinishingBeforeAccountResolution.make({ profile, termsAcceptedAt, submittedAt }));
    }),
  );
});

describe("records a writer-enabled release stores, decoded by the same release with ACCOUNT_RESOLUTION unset", () => {
  const secondAttempt = AccountWriteOutcome.nextAttempt(AccountWriteOutcome.firstAttempt);
  const requiredAt = DateTime.makeUnsafe("2026-10-27T10:00:05Z");
  const retriedAt = DateTime.makeUnsafe("2026-10-28T09:00:00Z");
  const abandonedAt = DateTime.makeUnsafe("2026-10-29T09:00:00Z");

  const finishing = (accountWrite: AccountWriteOutcome.AccountWriteOutcome) =>
    ClientOnboardingState.cases.Finishing.make({
      reminders: "active",
      profile,
      termsAcceptedAt,
      submittedAt,
      accountWrite,
    });

  const finishingReply = { state: "finishing", profile, termsAcceptedAt, submittedAt } as const;

  it.effect("decode every stored state, event and reply", () =>
    Effect.gen(function* () {
      const states = yield* ReleaseFixtures.decodeStates(accountResolution);
      const events = yield* ReleaseFixtures.decodeEvents(accountResolution);
      const replies = yield* ReleaseFixtures.decodeReplies(accountResolution);
      const decoded = { states, events, replies };

      expect(decoded).toStrictEqual({
        states: {
          ResolutionRequired: finishing(
            AccountWriteOutcome.AccountWriteOutcome.cases.ResolutionRequired.make({
              attempt: AccountWriteOutcome.firstAttempt,
              reason: "missing-user",
              at: requiredAt,
            }),
          ),
          Retried: finishing(AccountWriteOutcome.AccountWriteOutcome.cases.Pending.make({ attempt: secondAttempt })),
          Abandoned: finishing(
            AccountWriteOutcome.AccountWriteOutcome.cases.Abandoned.make({
              attempt: secondAttempt,
              reason: "disallowed-status",
              at: abandonedAt,
            }),
          ),
        },
        events: [
          AccountResolutionRequired.make({
            at: requiredAt,
            attempt: AccountWriteOutcome.firstAttempt,
            reason: "missing-user",
          }),
          AccountWriteRetried.make({
            at: retriedAt,
            attempt: secondAttempt,
            requestId: AccountWriteOutcome.AccountResolutionRequestId.make("retry-1"),
          }),
          Submit.SubmissionRepeated.make({ at: retriedAt, attempt: secondAttempt }),
          AccountWriteRechecked.make({ at: retriedAt, attempt: secondAttempt }),
          AccountResolutionRequired.make({ at: retriedAt, attempt: secondAttempt, reason: "disallowed-status" }),
          AccountWriteAbandoned.make({
            at: abandonedAt,
            attempt: secondAttempt,
            requestId: AccountWriteOutcome.AccountResolutionRequestId.make("abandon-1"),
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
      const { decide } = ClientOnboarding.definition;
      const requestId = AccountWriteOutcome.AccountResolutionRequestId.make("operator-1");

      const refusals = yield* Effect.forEach(
        [required, retried, abandoned],
        (state) =>
          Effect.all(
            [
              decidedWith("retry")(
                decide.RequireAccountResolution(
                  state,
                  RequireAccountResolution.make({ userId: target, attempt: secondAttempt, reason: "missing-user" }),
                  context,
                ),
              ).pipe(Effect.flip),
              decidedWith("retry")(
                decide.RetryAccountResolution(
                  state,
                  RetryAccountResolution.make({ userId: target, attempt: AccountWriteOutcome.firstAttempt, requestId }),
                  context,
                ),
              ).pipe(Effect.flip),
              decidedWith("retry")(
                decide.AbandonAccountResolution(
                  state,
                  AbandonAccountResolution.make({
                    userId: target,
                    attempt: AccountWriteOutcome.firstAttempt,
                    requestId,
                  }),
                  context,
                ),
              ).pipe(Effect.flip),
            ],
            { concurrency: 1 },
          ).pipe(Effect.map((refusedBy) => Array.map(refusedBy, (error) => error._tag))),
        { concurrency: 1 },
      );

      const refused = ["AccountResolutionDisabled", "AccountResolutionDisabled", "AccountResolutionDisabled"];

      expect(refusals).toStrictEqual([refused, refused, refused]);
    }),
  );

  it.effect("record a maintenance retry or abandonment as the stored events, with their wire fields", () =>
    Effect.gen(function* () {
      const required = yield* Function.pipe(
        accountResolution.states.ResolutionRequired,
        Schema.decodeEffect(Schema.toCodecJson(ClientOnboardingState)),
      );

      const requestId = MaintenanceRequestId.make("0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");
      const context = decideAt(retriedAt);

      const resolve = (action: "retry" | "abandon") => {
        const decision = ClientOnboarding.definition.decide.ResolveAccountResolution(
          required,
          ResolveAccountResolution.make({
            userId: target,
            action,
            attempt: AccountWriteOutcome.firstAttempt,
            requestId,
          }),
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

      const decoded = yield* ReleaseFixtures.decodeEvents({ ...accountResolution, events: encoded });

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
          AccountWriteAbandoned.make({ at: retriedAt, attempt: AccountWriteOutcome.firstAttempt, requestId }),
        ],
      });
    }),
  );
});

describe("pre-account-case-retention fixtures, decoded with the current schemas", () => {
  const secondAttempt = AccountWriteOutcome.nextAttempt(AccountWriteOutcome.firstAttempt);
  const requiredAt = DateTime.makeUnsafe("2026-10-27T10:00:05Z");
  const retriedAt = DateTime.makeUnsafe("2026-10-28T09:00:00Z");
  const failedAgainAt = DateTime.makeUnsafe("2026-10-28T09:00:05Z");
  const abandonedAt = DateTime.makeUnsafe("2026-10-29T09:00:00Z");
  const closedAt = DateTime.makeUnsafe("2026-10-29T10:00:00Z");

  const finishing = (accountWrite: AccountWriteOutcome.AccountWriteOutcome) =>
    ClientOnboardingState.cases.Finishing.make({
      reminders: "active",
      profile,
      termsAcceptedAt,
      submittedAt,
      accountWrite,
    });

  const finishingReply = { state: "finishing", profile, termsAcceptedAt, submittedAt } as const;

  it.effect("decode every stored state, with no account case on Finishing or Completed", () =>
    Effect.gen(function* () {
      const states = yield* ReleaseFixtures.decodeStates(preAccountCaseRetention);

      expect({
        states,
        cases: Array.map(
          [states.Pending, states.ResolutionRequired, states.Retried, states.Abandoned, states.Completed],
          (state) => Predicate.hasProperty(state, "case"),
        ),
      }).toStrictEqual({
        states: {
          NotStarted: ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }),
          NeedsProfile: ClientOnboardingState.cases.NeedsProfile.make({
            startedAt,
            generation: second,
            reminders: "active",
          }),
          NeedsTerms: ClientOnboardingState.cases.NeedsTerms.make({ profile, generation: second, reminders: "active" }),
          ReadyToSubmit: ClientOnboardingState.cases.ReadyToSubmit.make({
            profile,
            termsAcceptedAt,
            generation: second,
            reminders: "active",
          }),
          Pending: finishing(AccountWriteOutcome.pendingFirstAttempt),
          ResolutionRequired: finishing(
            AccountWriteOutcome.AccountWriteOutcome.cases.ResolutionRequired.make({
              attempt: AccountWriteOutcome.firstAttempt,
              reason: "missing-user",
              at: requiredAt,
            }),
          ),
          Retried: finishing(AccountWriteOutcome.AccountWriteOutcome.cases.Pending.make({ attempt: secondAttempt })),
          Abandoned: finishing(
            AccountWriteOutcome.AccountWriteOutcome.cases.Abandoned.make({
              attempt: secondAttempt,
              reason: "disallowed-status",
              at: abandonedAt,
            }),
          ),
          Completed: ClientOnboardingState.cases.Completed.make({
            profile,
            termsAcceptedAt,
            submittedAt,
            completedAt: closedAt,
          }),
          Churned: ClientOnboardingState.cases.Churned.make({
            churnedAt,
            resume: ClientOnboardingState.cases.NeedsTerms.make({ profile, generation: second, reminders: "stopped" }),
          }),
        },
        cases: [false, false, false, false, false],
      });
    }),
  );

  it.effect("decode every stored event", () =>
    Effect.gen(function* () {
      const events = yield* ReleaseFixtures.decodeEvents(preAccountCaseRetention);

      expect(events).toStrictEqual([
        OnboardingStarted.make({ at: startedAt }),
        RemindersStopped.make({ at: stoppedAt }),
        ProfileSaved.make({ profile }),
        TermsAccepted.make({ at: termsAcceptedAt }),
        Submit.OnboardingSubmitted.make({ at: submittedAt }),
        AccountResolutionRequired.make({
          at: requiredAt,
          attempt: AccountWriteOutcome.firstAttempt,
          reason: "missing-user",
        }),
        AccountWriteRetried.make({
          at: retriedAt,
          attempt: secondAttempt,
          requestId: AccountWriteOutcome.AccountResolutionRequestId.make("retry-1"),
        }),
        Submit.SubmissionRepeated.make({ at: repeatedAt, attempt: secondAttempt }),
        AccountWriteRechecked.make({ at: recheckedAt, attempt: secondAttempt }),
        AccountResolutionRequired.make({ at: failedAgainAt, attempt: secondAttempt, reason: "disallowed-status" }),
        AccountWriteAbandoned.make({
          at: abandonedAt,
          attempt: secondAttempt,
          requestId: AccountWriteOutcome.AccountResolutionRequestId.make("abandon-1"),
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
      const replies = yield* ReleaseFixtures.decodeReplies(preAccountCaseRetention);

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
      const retried = yield* Function.pipe(
        preAccountCaseRetention.states.Retried,
        Schema.decodeEffect(Schema.toCodecJson(ClientOnboardingState)),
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
        ClientOnboardingState.cases.Finishing.make({
          reminders: "active",
          profile,
          termsAcceptedAt,
          submittedAt,
          accountWrite: AccountWriteOutcome.AccountWriteOutcome.cases.ResolutionRequired.make({
            attempt: secondAttempt,
            reason: "disallowed-status",
            at: failedAgainAt,
          }),
          case: AccountCase.AccountCase.make({
            openedAt: failedAgainAt,
            openedSeq: AccountCase.AccountCaseSeq.make(9),
          }),
        }),
      );
    }),
  );
});

const ProgressBeforeRetention = Schema.Struct({
  state: Schema.Literals(["not-started", "in-progress", "churned", "finishing", "completed"]),
  profile: Profile.pipe(Schema.optionalKey),
  termsAcceptedAt: Schema.DateTimeUtc.pipe(Schema.optionalKey),
  submittedAt: Schema.DateTimeUtc.pipe(Schema.optionalKey),
  accountWrite: Schema.Literals(["pending", "resolution-required", "abandoned"]).pipe(Schema.optionalKey),
  next: Schema.Array(Step),
});

const StateBeforeRetention = Schema.Union([
  ClientOnboardingState.cases.NotStarted,
  ClientOnboardingState.cases.NeedsProfile,
  ClientOnboardingState.cases.NeedsTerms,
  ClientOnboardingState.cases.ReadyToSubmit,
  Schema.TaggedStruct("Finishing", {
    profile: Profile,
    termsAcceptedAt: Schema.DateTimeUtc,
    submittedAt: Schema.DateTimeUtc,
    accountWrite: AccountWriteOutcome.StoredAccountWriteOutcome,
  }),
  Schema.TaggedStruct("Completed", {
    profile: Profile,
    termsAcceptedAt: Schema.DateTimeUtc,
    submittedAt: Schema.DateTimeUtc,
    completedAt: Schema.DateTimeUtc,
  }),
  ClientOnboardingState.cases.Churned,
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
    erasedThrough: AccountCase.ErasedThrough.make(12),
  });

  it.effect("decodes with no profile, replies not-started with no step to take, and inspects as Expired", () =>
    Effect.gen(function* () {
      const states = yield* ReleaseFixtures.decodeStates(accountCaseRetention);
      const replies = yield* ReleaseFixtures.decodeReplies(accountCaseRetention);

      expect({
        states,
        replies,
        diagnosis: Record.map(states, (state) => diagnose(state, AccountCase.accountCaseTimings)._tag),
      }).toStrictEqual({
        states: { Expired: expired },
        replies: { Expired: { state: "not-started", next: [] } },
        diagnosis: { Expired: "Expired" },
      });
    }),
  );

  it.effect("is replied to a client built before retention as not-started", () =>
    Effect.gen(function* () {
      const sent = yield* Function.pipe(
        toProgress(expired),
        Schema.encodeEffect(Progress.pipe(Schema.toCodecJson, Schema.fromJsonString)),
      );

      const decoded = yield* Function.pipe(
        sent,
        Schema.decodeEffect(ProgressBeforeRetention.pipe(Schema.toCodecJson, Schema.fromJsonString)),
      );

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
        const failure = yield* Function.pipe(
          accountCaseRetention.states.Expired,
          Schema.decodeEffect(Schema.toCodecJson(StateBeforeRetention), { reportInput: true }),
          Effect.flip,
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
      const { decide } = ClientOnboarding.definition;
      const context = decideAt(resumedAt);
      const requestId = AccountWriteOutcome.AccountResolutionRequestId.make("operator-1");
      const refusal = (step: Step) => StepNotAllowed.make({ step, progress: { state: "not-started", next: [] } });

      const steps = yield* Effect.all(
        {
          start: asSam(decide.StartOnboarding(expired, StartOnboarding.make({ userId: target }), context)),
          stop: asSam(decide.StopReminders(expired, StopReminders.make({ userId: target }), context)),
          profile: asSam(decide.SaveProfile(expired, SaveProfile.make({ userId: target, profile }), context)).pipe(
            Effect.flip,
          ),
          terms: asSam(decide.AcceptTerms(expired, AcceptTerms.make({ userId: target }), context)).pipe(Effect.flip),
          submit: asSam(decide.Submit(expired, Submit.Submit.make({ userId: target }), context)).pipe(Effect.flip),
        },
        { concurrency: 1 },
      );

      const resolutions = yield* Effect.all(
        {
          require: decidedWith("record")(
            decide.RequireAccountResolution(
              expired,
              RequireAccountResolution.make({
                userId: target,
                attempt: AccountWriteOutcome.firstAttempt,
                reason: "missing-user",
              }),
              context,
            ),
          ),
          retry: decidedWith("record")(
            decide.RetryAccountResolution(
              expired,
              RetryAccountResolution.make({ userId: target, attempt: AccountWriteOutcome.firstAttempt, requestId }),
              context,
            ),
          ),
          abandon: decidedWith("record")(
            decide.AbandonAccountResolution(
              expired,
              AbandonAccountResolution.make({ userId: target, attempt: AccountWriteOutcome.firstAttempt, requestId }),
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
          attempt: AccountWriteOutcome.firstAttempt,
          requestId: MaintenanceRequestId.make("0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d"),
        }),
        context,
      );

      const refusedMaintenance = yield* (
        Effect.isEffect(maintenance)
          ? Effect.provideService(maintenance, AccountResolutionAuthority, "record")
          : Effect.die("ResolveAccountResolution decided without an Effect")
      ).pipe(Effect.flip);

      expect({
        steps,
        resolutions,
        scheduled: {
          complete: decide.CompleteOnboarding(
            expired,
            CompleteOnboarding.make({ userId: target, attempt: AccountWriteOutcome.firstAttempt }),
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
  const openedSeq = AccountCase.AccountCaseSeq.make(4);
  const expiredAt = DateTime.makeUnsafe("2026-11-26T10:00:05Z");

  it.effect("decode with this release", () =>
    ReleaseFixtures.decodeEvents(accountCaseTimers).pipe(
      Effect.map((events) => {
        expect(events).toStrictEqual([
          AccountCaseReviewDue.make({ stage: "review", openedSeq, openedAt }),
          AccountCaseReviewDue.make({ stage: "final-notice", openedSeq, openedAt }),
          AccountCaseExpired.make({ at: expiredAt, openedSeq, openedAt, outcome: "unresolved" }),
          AccountCaseExpired.make({ at: expiredAt, openedSeq, openedAt, outcome: "resolved" }),
        ]);
      }),
    ),
  );

  it.effect("leave stored review and expiry jobs that this release refuses, because they name no userId", () =>
    ReleaseFixtures.refuseCommands(accountCaseTimers).pipe(
      Effect.map((refused) => {
        expect(refused).toStrictEqual([
          { refused: "ReviewAccountCase", message: missingUserId },
          { refused: "ReviewAccountCase", message: missingUserId },
          { refused: "ExpireAccountCase", message: missingUserId },
        ]);
      }),
    ),
  );

  it.effect("fail the event decode of a release built before the timers, so rollback stops at this release", () =>
    Effect.forEach(
      accountCaseTimers.events,
      (event) =>
        Function.pipe(
          event,
          Schema.decodeEffect(
            Schema.toCodecJson(
              Schema.Union(
                Array.filter(
                  ClientOnboarding.definition.events,
                  (member) => member !== AccountCaseReviewDue && member !== AccountCaseExpired,
                ),
              ),
            ),
            { reportInput: true },
          ),
          Effect.flip,
        ),
      { concurrency: 1 },
    ).pipe(
      Effect.map((refused) => {
        expect(refusedTags(refused)).toStrictEqual([
          { issue: "AnyOf", refused: "AccountCaseReviewDue" },
          { issue: "AnyOf", refused: "AccountCaseReviewDue" },
          { issue: "AnyOf", refused: "AccountCaseExpired" },
          { issue: "AnyOf", refused: "AccountCaseExpired" },
        ]);
      }),
    ),
  );
});

describe("case erasure records a writer release stores", () => {
  const openedAt = DateTime.makeUnsafe("2026-10-27T10:00:05Z");
  const expiredAt = DateTime.makeUnsafe("2026-11-26T10:00:05Z");
  const erasedAt = DateTime.makeUnsafe("2026-11-26T10:00:06Z");
  const through = AccountCase.ErasedThrough.make(8);

  it.effect(
    "decode with this release, keeping a stopped reminder preference on Finishing and Expired, but not the job",
    () =>
      Effect.gen(function* () {
        const states = yield* ReleaseFixtures.decodeStates(caseErasure);
        const events = yield* ReleaseFixtures.decodeEvents(caseErasure);
        const commands = yield* ReleaseFixtures.refuseCommands(caseErasure);

        expect({ states, events, commands }).toStrictEqual({
          states: {
            Finishing: ClientOnboardingState.cases.Finishing.make({
              profile,
              termsAcceptedAt,
              submittedAt,
              accountWrite: AccountWriteOutcome.AccountWriteOutcome.cases.ResolutionRequired.make({
                attempt: AccountWriteOutcome.firstAttempt,
                reason: "missing-user",
                at: openedAt,
              }),
              case: AccountCase.AccountCase.make({ openedAt, openedSeq: AccountCase.AccountCaseSeq.make(5) }),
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
      const { Expired } = yield* ReleaseFixtures.decodeStates(caseErasure);
      const [erased] = yield* ReleaseFixtures.decodeEvents(caseErasure);

      const restarted =
        Expired !== undefined && Predicate.isTagged(erased, "CaseErased")
          ? ClientOnboarding.definition.evolve.CaseErased(Expired, erased, {
              id: UserId.make("u-sam"),
              stream: "ClientOnboarding/u-sam",
              seq: 9,
              at: erasedAt,
              commandId: "confirm-erased",
              correlationId: "confirm-erased",
            })
          : undefined;

      expect(restarted).toStrictEqual(ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }));
    }),
  );

  it.effect("fail the event decode of a release built before the erasure, so rollback stops at this release", () =>
    Effect.forEach(
      caseErasure.events,
      (event) =>
        Function.pipe(
          event,
          Schema.decodeEffect(
            Schema.toCodecJson(
              Schema.Union(Array.filter(ClientOnboarding.definition.events, (member) => member !== CaseErased)),
            ),
            { reportInput: true },
          ),
          Effect.flip,
        ),
      { concurrency: 1 },
    ).pipe(
      Effect.map((refused) => {
        expect(refusedTags(refused)).toStrictEqual([{ issue: "AnyOf", refused: "CaseErased" }]);
      }),
    ),
  );
});

const refusedTags = (failures: ReadonlyArray<Schema.SchemaError>) =>
  Array.map(failures, (failure) => ({
    issue: failure.issue._tag,
    refused: Predicate.hasProperty(failure.issue.input, "_tag") ? failure.issue.input._tag : failure.issue.input,
  }));

describe("pre-account-deletion fixtures, decoded with the current schemas", () => {
  const generation = Generation.make(4);
  const openedSeq = AccountCase.AccountCaseSeq.make(6);
  const openedAt = DateTime.makeUnsafe("2026-10-27T10:00:05Z");
  const closedAt = DateTime.makeUnsafe("2026-10-29T10:00:00Z");
  const expiredAt = DateTime.makeUnsafe("2026-11-26T10:00:05Z");
  const deletedAt = DateTime.makeUnsafe("2026-12-02T09:00:00Z");
  const accountCase = AccountCase.AccountCase.make({ openedAt, openedSeq });
  const secondAttempt = AccountWriteOutcome.nextAttempt(AccountWriteOutcome.firstAttempt);
  const finished = { profile, termsAcceptedAt, submittedAt };
  const finishedReply = { state: "finishing", profile, termsAcceptedAt, submittedAt } as const;
  const completedReply = { state: "completed", profile, termsAcceptedAt, submittedAt, next: [] } as const;

  const readyToSubmit = ClientOnboardingState.cases.ReadyToSubmit.make({
    profile,
    termsAcceptedAt,
    generation,
    reminders: "stopped",
  });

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
      const states = yield* ReleaseFixtures.decodeStates(preAccountDeletion);

      expect(states).toStrictEqual({
        NotStarted: ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }),
        NeedsProfile: ClientOnboardingState.cases.NeedsProfile.make({ startedAt, generation, reminders: "active" }),
        NeedsTerms: ClientOnboardingState.cases.NeedsTerms.make({ profile, generation, reminders: "active" }),
        ReadyToSubmit: readyToSubmit,
        Pending: ClientOnboardingState.cases.Finishing.make({
          ...finished,
          accountWrite: AccountWriteOutcome.pendingFirstAttempt,
          reminders: "active",
        }),
        ResolutionRequired: ClientOnboardingState.cases.Finishing.make({
          ...finished,
          accountWrite: AccountWriteOutcome.AccountWriteOutcome.cases.ResolutionRequired.make({
            attempt: secondAttempt,
            reason: "missing-user",
            at: openedAt,
          }),
          case: accountCase,
          reminders: "stopped",
        }),
        Abandoned: ClientOnboardingState.cases.Finishing.make({
          ...finished,
          accountWrite: AccountWriteOutcome.AccountWriteOutcome.cases.Abandoned.make({
            attempt: secondAttempt,
            reason: "disallowed-status",
            at: openedAt,
          }),
          case: accountCase,
          reminders: "active",
        }),
        Completed: ClientOnboardingState.cases.Completed.make({ ...finished, completedAt: closedAt }),
        CompletedWithCase: ClientOnboardingState.cases.Completed.make({
          ...finished,
          completedAt: closedAt,
          case: accountCase,
        }),
        Churned: ClientOnboardingState.cases.Churned.make({ churnedAt, resume: readyToSubmit }),
        Expired: ClientOnboardingState.cases.Expired.make({
          expiredAt,
          caseOpenedAt: openedAt,
          erasedThrough: AccountCase.ErasedThrough.make(9),
          reminders: "stopped",
        }),
      });
    }),
  );

  it.effect("decode every stored event, and refuse every scheduled job, which names no userId", () =>
    Effect.gen(function* () {
      const events = yield* ReleaseFixtures.decodeEvents(preAccountDeletion);
      const commands = yield* ReleaseFixtures.refuseCommands(preAccountDeletion);

      expect({ events, commands }).toStrictEqual({
        events: [
          OnboardingStarted.make({ at: startedAt }),
          ProfileSaved.make({ profile }),
          TermsAccepted.make({ at: termsAcceptedAt }),
          Submit.OnboardingSubmitted.make({ at: submittedAt }),
          Submit.SubmissionRepeated.make({ at: submittedAt, attempt: AccountWriteOutcome.firstAttempt }),
          AccountWriteRechecked.make({ at: submittedAt, attempt: AccountWriteOutcome.firstAttempt }),
          AccountResolutionRequired.make({
            at: openedAt,
            attempt: AccountWriteOutcome.firstAttempt,
            reason: "missing-user",
          }),
          AccountWriteRetried.make({
            at: openedAt,
            attempt: secondAttempt,
            requestId: AccountWriteOutcome.AccountResolutionRequestId.make("retry-1"),
          }),
          AccountWriteAbandoned.make({
            at: openedAt,
            attempt: secondAttempt,
            requestId: AccountWriteOutcome.AccountResolutionRequestId.make("abandon-1"),
          }),
          OnboardingCompleted.make({ at: closedAt }),
          ReminderDue.make({ stage: "1m", generation }),
          ChurnedEvent.make({ at: churnedAt }),
          OnboardingResumed.make({ at: churnedAt }),
          RemindersStopped.make({ at: churnedAt }),
          AccountCaseReviewDue.make({ stage: "final-notice", openedSeq, openedAt }),
          AccountCaseExpired.make({ at: expiredAt, openedSeq, openedAt, outcome: "unresolved" }),
          CaseErased.make({ at: expiredAt, through: AccountCase.ErasedThrough.make(9) }),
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
      const replies = yield* ReleaseFixtures.decodeReplies(preAccountDeletion);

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
        const states = yield* ReleaseFixtures.decodeStates(preAccountDeletion);
        const { evolve } = ClientOnboarding.definition;

        const deleted = Record.map(states, (state) =>
          evolve.AccountDeletionRequested(state, AccountDeletionRequested.make({ at: deletedAt }), envelope(12)),
        );

        const expired = Function.pipe(
          states,
          Record.filter(ClientOnboardingState.isAnyOf(["NeedsProfile", "NeedsTerms", "ReadyToSubmit", "Churned"])),
          Record.map((state) =>
            evolve.WorkflowExpired(state, WorkflowExpired.make({ generation, at: deletedAt }), envelope(12)),
          ),
        );

        const tombstone = ClientOnboardingState.cases.Deleted.make({
          requestedAt: deletedAt,
          erasedThrough: AccountCase.ErasedThrough.make(12),
        });

        expect({ deleted, expired }).toStrictEqual({
          deleted: Record.map(states, () => tombstone),
          expired: {
            NeedsProfile: ClientOnboardingState.cases.NotStarted.make({ reminders: "active" }),
            NeedsTerms: ClientOnboardingState.cases.NotStarted.make({ reminders: "active" }),
            ReadyToSubmit: ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }),
            Churned: ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }),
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
        const states = yield* ReleaseFixtures.decodeStates(accountDeletion);
        const events = yield* ReleaseFixtures.decodeEvents(accountDeletion);
        const commands = yield* ReleaseFixtures.refuseCommands(accountDeletion);
        const replies = yield* ReleaseFixtures.decodeReplies(accountDeletion);

        expect({
          states,
          events,
          commands,
          replies,
          progress: Record.map(states, toProgress),
          diagnosis: Record.map(states, (state) => diagnose(state, AccountCase.accountCaseTimings)._tag),
        }).toStrictEqual({
          states: {
            Deleted: ClientOnboardingState.cases.Deleted.make({
              requestedAt,
              erasedThrough: AccountCase.ErasedThrough.make(7),
            }),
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
        const states = yield* Effect.forEach(
          Record.values(accountDeletion.states),
          (state) =>
            Function.pipe(
              state,
              Schema.decodeEffect(
                Schema.toCodecJson(
                  Schema.Union(
                    Array.filter(
                      Record.values(ClientOnboardingState.cases),
                      (member) => member !== ClientOnboardingState.cases.Deleted,
                    ),
                  ),
                ),
                { reportInput: true },
              ),
              Effect.flip,
            ),
          { concurrency: 1 },
        );

        const events = yield* Effect.forEach(
          accountDeletion.events,
          (event) =>
            Function.pipe(
              event,
              Schema.decodeEffect(
                Schema.toCodecJson(
                  Schema.Union(
                    Array.filter(
                      ClientOnboarding.definition.events,
                      (member) => member !== AccountDeletionRequested && member !== WorkflowExpired,
                    ),
                  ),
                ),
                { reportInput: true },
              ),
              Effect.flip,
            ),
          { concurrency: 1 },
        );

        const commands = yield* Effect.forEach(
          accountDeletion.commands,
          (command) =>
            Function.pipe(
              command,
              Schema.decodeEffect(
                Schema.toCodecJson(
                  Schema.Union(
                    Array.filter(
                      ClientOnboarding.definition.commands,
                      (member) => member !== ExpireWorkflow && member !== DeleteAccount,
                    ),
                  ),
                ),
                { reportInput: true },
              ),
              Effect.flip,
            ),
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
  const openedSeq = AccountCase.AccountCaseSeq.make(6);

  it.effect("decode with this release, each naming its workflow in userId", () =>
    ReleaseFixtures.decodeCommands(keyedCommands).pipe(
      Effect.map((commands) => {
        expect(commands).toStrictEqual([
          RecheckAccountWrite.make({ userId: target }),
          RemindClient.make({ userId: target, stage: "12h", generation }),
          ChurnClient.make({ userId: target, generation }),
          ExpireWorkflow.make({ userId: target, generation }),
          ReviewAccountCase.make({ userId: target, stage: "review", openedSeq }),
          ExpireAccountCase.make({ userId: target, openedSeq }),
        ]);
      }),
    ),
  );
});
