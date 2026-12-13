import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";

import { AccountStatus } from "../src/AccountStatus.external.ts";
import { AcceptTerms, TermsAccepted } from "../src/Client/AcceptTerms.command.ts";
import { ErasedThrough, accountCaseTimings } from "../src/Client/AccountCase.ts";
import { AccountCaseAlert } from "../src/Client/AccountCaseAlert.external.ts";
import { CaseErasureResult, CaseStore } from "../src/Client/CaseStore.external.ts";
import { ChurnClient, Churned } from "../src/Client/ChurnClient.command.ts";
import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { ClientOnboardingState } from "../src/Client/ClientOnboardingState.ts";
import { OnboardingCompleted } from "../src/Client/CompleteOnboarding.command.ts";
import { WorkflowExpired } from "../src/Client/ExpireWorkflow.command.ts";
import { Generation } from "../src/Client/Generation.ts";
import { OnboardingResumed } from "../src/Client/OnboardingResumed.event.ts";
import * as RemindClient from "../src/Client/RemindClient.command.ts";
import { DeliveryKey, ReminderMail } from "../src/Client/ReminderMail.external.ts";
import { ReminderOffsets } from "../src/Client/ReminderOffsets.ts";
import { ProfileSaved, SaveProfile } from "../src/Client/SaveProfile.command.ts";
import { OnboardingStarted, StartOnboarding } from "../src/Client/StartOnboarding.command.ts";
import { RemindersStopped, StopReminders } from "../src/Client/StopReminders.command.ts";
import { OnboardingSubmitted, Submit } from "../src/Client/Submit.command.ts";
import { CurrentActor } from "../src/CurrentActor.context.ts";
import { Onboarding, onboardingHandlers } from "../src/Onboarding.model.ts";
import type { Profile } from "../src/Profile.ts";
import type { Progress } from "../src/Progress.ts";
import { StepNotAllowed } from "../src/StepNotAllowed.rejection.ts";
import { UserId } from "../src/UserId.ts";

const sendsEveryReminder = ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void }));

const story = Story.make(Onboarding, {
  layer: onboardingHandlers("record", accountCaseTimings).pipe(
    Layer.provide([ReminderOffsets.layer, sendsEveryReminder]),
  ),
  stub: [AccountStatus, AccountCaseAlert, CaseStore],
});

const sam = ClientOnboarding.ref("u-sam");

const asSam = Story.provide(CurrentActor, { userId: "u-sam", role: "client", status: "created" });

const profile: Profile = { displayName: "Sam", countryCode: "MT" };

const at = (iso: string) => DateTime.makeUnsafe(iso);

const due = (stage: RemindClient.ReminderStage, generation: number) =>
  RemindClient.ReminderDue.make({ stage, generation: Generation.make(generation) });

const mailed = (stage: RemindClient.ReminderStage, seq: number) =>
  [
    Story.call(`${stage}:${seq}`, ReminderMail.send, {
      userId: UserId.make("u-sam"),
      stage,
      deliveryKey: DeliveryKey.make(`ClientOnboarding/u-sam:${seq}`),
    }),
    Story.returned(`${stage}:${seq}`, ReminderMail.send, undefined),
  ] as const;

describe("Reminders after the last activity", () => {
  it.effect("fires the 12-hour, one-week and one-month reminders after the start", () =>
    story(
      Story.clock("2026-10-27T09:00:00Z"),
      asSam,
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.then(sam, OnboardingStarted.make({ at: at("2026-10-27T09:00:00Z") })),
      Story.clock("2026-10-27T20:59:59Z"),
      Story.then(sam),
      Story.clock("2026-10-27T21:00:00Z"),
      Story.then(sam, due("12h", 1)),
      ...mailed("12h", 2),
      Story.clock("2026-11-03T08:59:59Z"),
      Story.then(sam),
      Story.clock("2026-11-03T09:00:00Z"),
      Story.then(sam, due("1w", 1)),
      ...mailed("1w", 3),
      Story.clock("2026-11-26T08:59:59Z"),
      Story.then(sam),
      Story.clock("2026-11-26T09:00:00Z"),
      Story.then(sam, due("1m", 1)),
      ...mailed("1m", 4),
      Story.state(sam, (state) =>
        expect(state).toEqual(
          ClientOnboardingState.cases.NeedsProfile.make({
            startedAt: at("2026-10-27T09:00:00Z"),
            generation: Generation.make(1),
            reminders: "active",
          }),
        ),
      ),
    ),
  );

  it.effect("restarts the clock on new activity, so the earlier generation's timers record nothing", () =>
    story(
      Story.clock("2026-10-27T09:00:00Z"),
      asSam,
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.then(sam, OnboardingStarted.make({ at: at("2026-10-27T09:00:00Z") })),
      Story.clock("2026-10-27T21:00:00Z"),
      Story.then(sam, due("12h", 1)),
      ...mailed("12h", 2),
      Story.clock("2026-10-30T09:00:00Z"),
      Story.when(SaveProfile.make({ userId: sam.id, profile })),
      Story.then(sam, ProfileSaved.make({ profile })),
      Story.clock("2026-10-30T21:00:00Z"),
      Story.then(sam, due("12h", 3)),
      ...mailed("12h", 4),
      Story.clock("2026-11-03T09:00:00Z"),
      Story.then(sam),
      Story.clock("2026-11-06T09:00:00Z"),
      Story.then(sam, due("1w", 3)),
      ...mailed("1w", 5),
      Story.clock("2026-11-27T09:00:00Z"),
      Story.then(sam),
      Story.state(sam, (state) =>
        expect(state).toEqual(
          ClientOnboardingState.cases.NeedsTerms.make({ profile, generation: Generation.make(3), reminders: "active" }),
        ),
      ),
      Story.clock("2026-11-29T09:00:00Z"),
      Story.then(sam, due("1m", 3)),
      ...mailed("1m", 6),
    ),
  );

  it.effect("keeps the clock when a repeated step records nothing", () =>
    story(
      Story.clock("2026-10-27T09:00:00Z"),
      asSam,
      Story.when(SaveProfile.make({ userId: sam.id, profile })),
      Story.then(sam, ProfileSaved.make({ profile })),
      Story.when(AcceptTerms.make({ userId: sam.id })),
      Story.then(sam, TermsAccepted.make({ at: at("2026-10-27T09:00:00Z") })),
      Story.clock("2026-10-29T09:00:00Z"),
      Story.then(sam, due("12h", 2)),
      ...mailed("12h", 3),
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.then(sam),
      Story.when(SaveProfile.make({ userId: sam.id, profile })),
      Story.then(sam),
      Story.when(AcceptTerms.make({ userId: sam.id })),
      Story.then(sam),
      Story.clock("2026-11-03T09:00:00Z"),
      Story.then(sam, due("1w", 2)),
      ...mailed("1w", 4),
      Story.then(sam),
    ),
  );
});

describe("Reminders around the submit", () => {
  it.effect("never reminds or churns a workflow in Finishing, even with timers armed before the submit", () =>
    story(
      Story.clock("2026-10-27T09:00:00Z"),
      asSam,
      Story.when(SaveProfile.make({ userId: sam.id, profile })),
      Story.then(sam, ProfileSaved.make({ profile })),
      Story.when(AcceptTerms.make({ userId: sam.id })),
      Story.then(sam, TermsAccepted.make({ at: at("2026-10-27T09:00:00Z") })),
      Story.given(sam, OnboardingSubmitted.make({ at: at("2026-10-27T09:30:00Z") })),
      Story.clock("2026-10-27T21:00:00Z"),
      Story.clock("2026-11-03T09:00:00Z"),
      Story.clock("2026-11-26T09:00:00Z"),
      Story.clock("2026-11-27T09:00:00Z"),
      Story.then(sam),
      Story.state(sam, (state) => expect(state._tag).toBe("Finishing")),
    ),
  );

  it.effect("never reminds or churns a completed workflow", () =>
    story(
      Story.clock("2026-10-27T09:00:00Z"),
      asSam,
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.when(SaveProfile.make({ userId: sam.id, profile })),
      Story.when(AcceptTerms.make({ userId: sam.id })),
      Story.when(Submit.make({ userId: sam.id })),
      Story.call(AccountStatus.markOnboarded, { userId: UserId.make("u-sam") }),
      Story.succeed(AccountStatus.markOnboarded, undefined),
      Story.then(
        sam,
        OnboardingStarted.make({ at: at("2026-10-27T09:00:00Z") }),
        ProfileSaved.make({ profile }),
        TermsAccepted.make({ at: at("2026-10-27T09:00:00Z") }),
        OnboardingSubmitted.make({ at: at("2026-10-27T09:00:00Z") }),
        OnboardingCompleted.make({ at: at("2026-10-27T09:00:00Z") }),
      ),
      Story.clock("2026-10-27T21:00:00Z"),
      Story.clock("2026-11-03T09:00:00Z"),
      Story.clock("2026-11-26T09:00:00Z"),
      Story.clock("2026-11-27T09:00:00Z"),
      Story.then(sam),
      Story.state(sam, (state) => expect(state._tag).toBe("Completed")),
    ),
  );
});

describe("Churn", () => {
  it.effect("churns one day after the last reminder, keeping the step to resume", () =>
    story(
      Story.clock("2026-10-27T09:00:00Z"),
      asSam,
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.then(sam, OnboardingStarted.make({ at: at("2026-10-27T09:00:00Z") })),
      Story.clock("2026-11-26T09:00:00Z"),
      Story.then(sam, due("12h", 1), due("1w", 1), due("1m", 1)),
      ...mailed("12h", 2),
      ...mailed("1w", 3),
      ...mailed("1m", 4),
      Story.clock("2026-11-27T08:59:59Z"),
      Story.then(sam),
      Story.clock("2026-11-27T09:00:00Z"),
      Story.then(sam, Churned.make({ at: at("2026-11-27T09:00:00Z") })),
      Story.state(sam, (state) =>
        expect(state).toEqual(
          ClientOnboardingState.cases.Churned.make({
            churnedAt: at("2026-11-27T09:00:00Z"),
            resume: ClientOnboardingState.cases.NeedsProfile.make({
              startedAt: at("2026-10-27T09:00:00Z"),
              generation: Generation.make(1),
              reminders: "active",
            }),
          }),
        ),
      ),
      Story.when(ChurnClient.make({ userId: sam.id, generation: Generation.make(1) })),
      Story.then(sam),
      Story.when(RemindClient.RemindClient.make({ userId: sam.id, stage: "1m", generation: Generation.make(1) })),
      Story.then(sam),
      Story.when(AcceptTerms.make({ userId: sam.id })),
      Story.rejected(StepNotAllowed.make({ step: "terms", progress: { state: "churned", next: ["profile"] } })),
      Story.then(sam),
    ),
  );
});

describe("Resuming after churn", () => {
  const churnedWithProfile = Story.given(
    sam,
    ProfileSaved.make({ profile }),
    Churned.make({ at: at("2026-11-27T09:00:00Z") }),
  );

  it.effect("resumes on a start that changes nothing else, and arms a new generation", () =>
    story(
      Story.clock("2026-12-01T10:00:00Z"),
      churnedWithProfile,
      asSam,
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.then(sam, OnboardingResumed.make({ at: at("2026-12-01T10:00:00Z") })),
      Story.replied<Progress>({ state: "in-progress", profile, next: ["profile", "terms"] }),
      Story.state(sam, (state) =>
        expect(state).toEqual(
          ClientOnboardingState.cases.NeedsTerms.make({ profile, generation: Generation.make(3), reminders: "active" }),
        ),
      ),
      Story.clock("2026-12-01T22:00:00Z"),
      Story.then(sam, due("12h", 3)),
      ...mailed("12h", 4),
    ),
  );

  it.effect("resumes and accepts the terms in one step, and only the newest generation reminds", () =>
    story(
      Story.clock("2026-12-01T10:00:00Z"),
      churnedWithProfile,
      asSam,
      Story.when(AcceptTerms.make({ userId: sam.id })),
      Story.then(
        sam,
        OnboardingResumed.make({ at: at("2026-12-01T10:00:00Z") }),
        TermsAccepted.make({ at: at("2026-12-01T10:00:00Z") }),
      ),
      Story.replied<Progress>({
        state: "in-progress",
        profile,
        termsAcceptedAt: at("2026-12-01T10:00:00Z"),
        next: ["profile", "submit"],
      }),
      Story.state(sam, (state) =>
        expect(state).toEqual(
          ClientOnboardingState.cases.ReadyToSubmit.make({
            profile,
            termsAcceptedAt: at("2026-12-01T10:00:00Z"),
            generation: Generation.make(4),
            reminders: "active",
          }),
        ),
      ),
      Story.clock("2026-12-01T22:00:00Z"),
      Story.then(sam, due("12h", 4)),
      ...mailed("12h", 5),
      Story.then(sam),
    ),
  );

  it.effect("refuses a step the resumed state refuses and stays churned", () =>
    story(
      Story.clock("2026-12-01T10:00:00Z"),
      churnedWithProfile,
      asSam,
      Story.when(Submit.make({ userId: sam.id })),
      Story.rejected(
        StepNotAllowed.make({ step: "submit", progress: { state: "churned", profile, next: ["profile", "terms"] } }),
      ),
      Story.then(sam),
      Story.state(sam, (state) => expect(state._tag).toBe("Churned")),
    ),
  );

  it.effect("resumes into a submit from a churned ReadyToSubmit, which completes", () =>
    story(
      Story.clock("2026-12-01T10:00:00Z"),
      Story.given(
        sam,
        ProfileSaved.make({ profile }),
        TermsAccepted.make({ at: at("2026-10-27T09:00:00Z") }),
        Churned.make({ at: at("2026-11-27T09:00:00Z") }),
      ),
      asSam,
      Story.when(Submit.make({ userId: sam.id })),
      Story.then(
        sam,
        OnboardingResumed.make({ at: at("2026-12-01T10:00:00Z") }),
        OnboardingSubmitted.make({ at: at("2026-12-01T10:00:00Z") }),
      ),
      Story.replied<Progress>({
        state: "finishing",
        profile,
        termsAcceptedAt: at("2026-10-27T09:00:00Z"),
        submittedAt: at("2026-12-01T10:00:00Z"),
        accountWrite: "pending",
        next: ["submit"],
      }),
      Story.call(AccountStatus.markOnboarded, { userId: UserId.make("u-sam") }),
      Story.succeed(AccountStatus.markOnboarded, undefined),
      Story.then(sam, OnboardingCompleted.make({ at: at("2026-12-01T10:00:00Z") })),
      Story.clock("2026-12-01T22:00:00Z"),
      Story.then(sam),
    ),
  );
});

const storyWith = (maybeExpireAfterChurn: Option.Option<Duration.Duration>) =>
  Story.make(Onboarding, {
    layer: onboardingHandlers("record", accountCaseTimings).pipe(
      Layer.provide([
        Layer.succeed(ReminderOffsets, { ...ReminderOffsets.defaults, expireAfterChurn: maybeExpireAfterChurn }),
        sendsEveryReminder,
      ]),
    ),
    stub: [AccountStatus, AccountCaseAlert, CaseStore],
  });

const expiring = storyWith(Option.some(Duration.days(60)));

const unset = storyWith(Option.none());

const samId = UserId.make("u-sam");

const erased = CaseErasureResult.cases.Erased.make({
  counts: { events: 4, receipts: 2, outbox: 0, scheduled: 0, inbox: 0 },
});

const expiredThrough = (through: number, generation: number) =>
  [
    Story.call(CaseStore.eraseChurn, {
      userId: samId,
      through: ErasedThrough.make(through),
      generation: Generation.make(generation),
    }),
    Story.succeed(CaseStore.eraseChurn, erased),
  ] as const;

describe("Workflow expiry after churn", () => {
  it.effect("expires a churned workflow the set period after its churn, keeping a stop, and erases it", () =>
    expiring(
      Story.clock("2026-10-27T09:00:00Z"),
      asSam,
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.when(StopReminders.make({ userId: sam.id })),
      Story.then(
        sam,
        OnboardingStarted.make({ at: at("2026-10-27T09:00:00Z") }),
        RemindersStopped.make({ at: at("2026-10-27T09:00:00Z") }),
      ),
      Story.clock("2026-11-27T09:00:00Z"),
      Story.then(sam, Churned.make({ at: at("2026-11-27T09:00:00Z") })),
      Story.clock("2027-01-26T08:59:59Z"),
      Story.then(sam),
      Story.clock("2027-01-26T09:00:00Z"),
      Story.then(sam, WorkflowExpired.make({ generation: Generation.make(1), at: at("2027-01-26T09:00:00Z") })),
      ...expiredThrough(4, 1),
      Story.state(sam, (state) =>
        expect(state).toStrictEqual(ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" })),
      ),
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.then(sam, OnboardingStarted.make({ at: at("2027-01-26T09:00:00Z") })),
      Story.replied<Progress>({ state: "in-progress", next: ["profile"] }),
    ),
  );

  it.effect("records nothing for the expiry of a generation resumed before it, and expires the resumed one later", () =>
    expiring(
      Story.clock("2026-10-27T09:00:00Z"),
      asSam,
      Story.when(SaveProfile.make({ userId: sam.id, profile })),
      Story.then(sam, ProfileSaved.make({ profile })),
      Story.clock("2026-11-27T09:00:00Z"),
      Story.then(sam, due("12h", 1), due("1w", 1), due("1m", 1), Churned.make({ at: at("2026-11-27T09:00:00Z") })),
      Story.clock("2026-12-01T10:00:00Z"),
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.then(sam, OnboardingResumed.make({ at: at("2026-12-01T10:00:00Z") })),
      Story.clock("2027-01-01T10:00:00Z"),
      Story.then(sam, due("12h", 6), due("1w", 6), due("1m", 6), Churned.make({ at: at("2027-01-01T10:00:00Z") })),
      Story.clock("2027-01-26T09:00:00Z"),
      Story.then(sam),
      Story.state(sam, (state) =>
        expect(state).toStrictEqual(
          ClientOnboardingState.cases.Churned.make({
            churnedAt: at("2027-01-01T10:00:00Z"),
            resume: ClientOnboardingState.cases.NeedsTerms.make({
              profile,
              generation: Generation.make(6),
              reminders: "active",
            }),
          }),
        ),
      ),
      Story.clock("2027-03-02T10:00:00Z"),
      Story.then(sam, WorkflowExpired.make({ generation: Generation.make(6), at: at("2027-03-02T10:00:00Z") })),
      ...expiredThrough(11, 6),
      Story.state(sam, (state) =>
        expect(state).toStrictEqual(ClientOnboardingState.cases.NotStarted.make({ reminders: "active" })),
      ),
    ),
  );

  it.effect("arms the expiry when the workflow churns, though no activity it saw armed one", () =>
    expiring(
      Story.given(sam, OnboardingStarted.make({ at: at("2026-10-27T09:00:00Z") }), ProfileSaved.make({ profile })),
      Story.clock("2026-12-01T10:00:00Z"),
      Story.when(ChurnClient.make({ userId: sam.id, generation: Generation.make(2) })),
      Story.then(sam, Churned.make({ at: at("2026-12-01T10:00:00Z") })),
      Story.clock("2027-01-30T09:59:59Z"),
      Story.then(sam),
      Story.clock("2027-01-30T10:00:00Z"),
      Story.then(sam, WorkflowExpired.make({ generation: Generation.make(2), at: at("2027-01-30T10:00:00Z") })),
      ...expiredThrough(4, 2),
      Story.state(sam, (state) =>
        expect(state).toStrictEqual(ClientOnboardingState.cases.NotStarted.make({ reminders: "active" })),
      ),
    ),
  );

  it.effect("runs the period from the churn's commit time, not from the last activity", () =>
    expiring(
      Story.clock("2026-10-27T09:00:00Z"),
      asSam,
      Story.when(SaveProfile.make({ userId: sam.id, profile })),
      Story.then(sam, ProfileSaved.make({ profile })),
      Story.clock("2026-12-07T09:00:00Z"),
      Story.then(sam, due("12h", 1), due("1w", 1), due("1m", 1), Churned.make({ at: at("2026-12-07T09:00:00Z") })),
      Story.clock("2027-01-26T09:00:00Z"),
      Story.then(sam),
      Story.clock("2027-02-05T08:59:59Z"),
      Story.then(sam),
      Story.clock("2027-02-05T09:00:00Z"),
      Story.then(sam, WorkflowExpired.make({ generation: Generation.make(1), at: at("2027-02-05T09:00:00Z") })),
      ...expiredThrough(6, 1),
    ),
  );

  it.effect("schedules no expiry while the period is unset, so a churned workflow stays churned", () =>
    unset(
      Story.clock("2026-10-27T09:00:00Z"),
      asSam,
      Story.when(SaveProfile.make({ userId: sam.id, profile })),
      Story.then(sam, ProfileSaved.make({ profile })),
      Story.clock("2026-11-27T09:00:00Z"),
      Story.then(sam, due("12h", 1), due("1w", 1), due("1m", 1), Churned.make({ at: at("2026-11-27T09:00:00Z") })),
      Story.clock("2028-10-27T09:00:00Z"),
      Story.then(sam),
      Story.state(sam, (state) => expect(state._tag).toBe("Churned")),
    ),
  );
});
