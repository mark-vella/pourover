import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";

import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";

import { AccountStatus } from "../src/AccountStatus.external.ts";
import { AcceptTerms, TermsAccepted } from "../src/Client/AcceptTerms.command.ts";
import { accountCaseTimings } from "../src/Client/AccountCase.ts";
import { AccountCaseAlert } from "../src/Client/AccountCaseAlert.external.ts";
import { CaseStore } from "../src/Client/CaseStore.external.ts";
import { ChurnClient, Churned } from "../src/Client/ChurnClient.command.ts";
import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { ClientOnboardingState } from "../src/Client/ClientOnboardingState.ts";
import { Generation } from "../src/Client/Generation.ts";
import { OnboardingResumed } from "../src/Client/OnboardingResumed.event.ts";
import { RemindClient, ReminderDue } from "../src/Client/RemindClient.command.ts";
import { ReminderMail } from "../src/Client/ReminderMail.external.ts";
import { ReminderOffsets } from "../src/Client/ReminderOffsets.ts";
import { ProfileSaved, SaveProfile } from "../src/Client/SaveProfile.command.ts";
import { OnboardingStarted, StartOnboarding } from "../src/Client/StartOnboarding.command.ts";
import { RemindersStopped, StopReminders } from "../src/Client/StopReminders.command.ts";
import { OnboardingSubmitted } from "../src/Client/Submit.command.ts";
import { CurrentActor } from "../src/CurrentActor.context.ts";
import { Onboarding, onboardingHandlers } from "../src/Onboarding.model.ts";
import { OnboardingForbidden } from "../src/OnboardingForbidden.rejection.ts";
import type { Profile } from "../src/Profile.ts";
import type { Progress } from "../src/Progress.ts";

const story = Story.make(Onboarding, {
  layer: onboardingHandlers("record", accountCaseTimings).pipe(Layer.provide(ReminderOffsets.layer)),
  stub: [AccountStatus, ReminderMail, AccountCaseAlert, CaseStore],
});

const sam = ClientOnboarding.ref("u-sam");

const asSam = Story.provide(CurrentActor, { userId: "u-sam", role: "client", status: "created" });

const asAlex = Story.provide(CurrentActor, { userId: "u-alex", role: "client", status: "created" });

const profile: Profile = { displayName: "Sam", countryCode: "MT" };

const renamed: Profile = { displayName: "Samuel", countryCode: "MT" };

const at = (iso: string) => DateTime.makeUnsafe(iso);

const { Churned: ChurnedState, NeedsProfile, NeedsTerms, ReadyToSubmit } = ClientOnboardingState.cases;

describe("StopReminders", () => {
  it.effect("records the stop once, after which no reminder is due, while churn still happens", () =>
    story(
      Story.clock("2026-10-27T09:00:00Z"),
      asSam,
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.then(sam, OnboardingStarted.make({ at: at("2026-10-27T09:00:00Z") })),
      Story.clock("2026-10-27T10:00:00Z"),
      Story.when(StopReminders.make({ userId: sam.id })),
      Story.then(sam, RemindersStopped.make({ at: at("2026-10-27T10:00:00Z") })),
      Story.replied<Progress>({ state: "in-progress", next: ["profile"] }),
      Story.when(StopReminders.make({ userId: sam.id })),
      Story.then(sam),
      Story.clock("2026-11-26T09:00:00Z"),
      Story.then(sam),
      Story.clock("2026-11-27T09:00:00Z"),
      Story.then(sam, Churned.make({ at: at("2026-11-27T09:00:00Z") })),
      Story.state(sam, (state) =>
        expect(state).toEqual(
          ChurnedState.make({
            churnedAt: at("2026-11-27T09:00:00Z"),
            resume: NeedsProfile.make({
              startedAt: at("2026-10-27T09:00:00Z"),
              generation: Generation.make(1),
              reminders: "stopped",
            }),
          }),
        ),
      ),
      Story.when(StopReminders.make({ userId: sam.id })),
      Story.then(sam),
    ),
  );

  it.effect("keeps reminders stopped through every later step and a resume after churn", () =>
    story(
      Story.clock("2026-10-27T09:00:00Z"),
      asSam,
      Story.when(StopReminders.make({ userId: sam.id })),
      Story.then(sam, RemindersStopped.make({ at: at("2026-10-27T09:00:00Z") })),
      Story.replied<Progress>({ state: "not-started", next: ["profile"] }),
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.then(sam, OnboardingStarted.make({ at: at("2026-10-27T09:00:00Z") })),
      Story.clock("2026-10-28T09:00:00Z"),
      Story.when(SaveProfile.make({ userId: sam.id, profile })),
      Story.then(sam, ProfileSaved.make({ profile })),
      Story.clock("2026-10-29T09:00:00Z"),
      Story.when(SaveProfile.make({ userId: sam.id, profile: renamed })),
      Story.then(sam, ProfileSaved.make({ profile: renamed })),
      Story.clock("2026-10-30T09:00:00Z"),
      Story.when(AcceptTerms.make({ userId: sam.id })),
      Story.then(sam, TermsAccepted.make({ at: at("2026-10-30T09:00:00Z") })),
      Story.clock("2026-10-31T09:00:00Z"),
      Story.when(SaveProfile.make({ userId: sam.id, profile })),
      Story.then(sam, ProfileSaved.make({ profile })),
      Story.clock("2026-12-01T09:00:00Z"),
      Story.then(sam, Churned.make({ at: at("2026-12-01T09:00:00Z") })),
      Story.clock("2026-12-02T09:00:00Z"),
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.then(sam, OnboardingResumed.make({ at: at("2026-12-02T09:00:00Z") })),
      Story.clock("2027-01-02T09:00:00Z"),
      Story.then(sam, Churned.make({ at: at("2027-01-02T09:00:00Z") })),
      Story.state(sam, (state) =>
        expect(state).toEqual(
          ChurnedState.make({
            churnedAt: at("2027-01-02T09:00:00Z"),
            resume: ReadyToSubmit.make({
              profile,
              termsAcceptedAt: at("2026-10-30T09:00:00Z"),
              generation: Generation.make(8),
              reminders: "stopped",
            }),
          }),
        ),
      ),
    ),
  );

  it.effect("keeps reminders stopped when the first step saves the profile without a start", () =>
    story(
      Story.clock("2026-10-27T09:00:00Z"),
      asSam,
      Story.when(StopReminders.make({ userId: sam.id })),
      Story.then(sam, RemindersStopped.make({ at: at("2026-10-27T09:00:00Z") })),
      Story.when(SaveProfile.make({ userId: sam.id, profile })),
      Story.then(sam, ProfileSaved.make({ profile })),
      Story.clock("2026-11-27T09:00:00Z"),
      Story.then(sam, Churned.make({ at: at("2026-11-27T09:00:00Z") })),
    ),
  );

  it.effect("leaves a workflow that still wants reminders reminded", () =>
    story(
      Story.clock("2026-10-27T09:00:00Z"),
      asSam,
      Story.given(sam, OnboardingStarted.make({ at: at("2026-10-27T09:00:00Z") })),
      Story.when(RemindClient.make({ userId: sam.id, stage: "12h", generation: Generation.make(1) })),
      Story.then(sam, ReminderDue.make({ stage: "12h", generation: Generation.make(1) })),
      Story.call(ReminderMail.send, { stage: "12h" }),
      Story.succeed(ReminderMail.send, undefined),
      Story.when(StopReminders.make({ userId: sam.id })),
      Story.then(sam, RemindersStopped.make({ at: at("2026-10-27T09:00:00Z") })),
      Story.when(RemindClient.make({ userId: sam.id, stage: "1w", generation: Generation.make(1) })),
      Story.then(sam),
      Story.when(ChurnClient.make({ userId: sam.id, generation: Generation.make(1) })),
      Story.then(sam, Churned.make({ at: at("2026-10-27T09:00:00Z") })),
    ),
  );

  it.effect("records the stop once after the client has submitted, without changing the progress it replies", () =>
    story(
      Story.clock("2026-10-27T09:00:00Z"),
      asSam,
      Story.given(
        sam,
        ProfileSaved.make({ profile }),
        TermsAccepted.make({ at: at("2026-10-27T09:00:00Z") }),
        OnboardingSubmitted.make({ at: at("2026-10-27T09:00:00Z") }),
      ),
      Story.when(StopReminders.make({ userId: sam.id })),
      Story.then(sam, RemindersStopped.make({ at: at("2026-10-27T09:00:00Z") })),
      Story.replied<Progress>({
        state: "finishing",
        profile,
        termsAcceptedAt: at("2026-10-27T09:00:00Z"),
        submittedAt: at("2026-10-27T09:00:00Z"),
        accountWrite: "pending",
        next: ["submit"],
      }),
      Story.when(StopReminders.make({ userId: sam.id })),
      Story.then(sam),
    ),
  );

  it.effect("refuses another client, who cannot stop the owner's reminders", () =>
    story(
      Story.clock("2026-10-27T09:00:00Z"),
      Story.given(sam, ProfileSaved.make({ profile })),
      asAlex,
      Story.when(StopReminders.make({ userId: sam.id })),
      Story.rejected(OnboardingForbidden.make({})),
      Story.then(sam),
      Story.state(sam, (state) =>
        expect(state).toEqual(NeedsTerms.make({ profile, generation: Generation.make(1), reminders: "active" })),
      ),
    ),
  );

  it.effect("records the stop on a churned workflow without resuming it", () =>
    story(
      Story.clock("2026-11-28T09:00:00Z"),
      asSam,
      Story.given(
        sam,
        OnboardingStarted.make({ at: at("2026-10-27T09:00:00Z") }),
        Churned.make({ at: at("2026-11-27T09:00:00Z") }),
      ),
      Story.when(StopReminders.make({ userId: sam.id })),
      Story.then(sam, RemindersStopped.make({ at: at("2026-11-28T09:00:00Z") })),
      Story.replied<Progress>({ state: "churned", next: ["profile"] }),
      Story.state(sam, (state) =>
        expect(state).toEqual(
          ChurnedState.make({
            churnedAt: at("2026-11-27T09:00:00Z"),
            resume: NeedsProfile.make({
              startedAt: at("2026-10-27T09:00:00Z"),
              generation: Generation.make(1),
              reminders: "stopped",
            }),
          }),
        ),
      ),
    ),
  );
});
