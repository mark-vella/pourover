import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";

import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";

import { AccountStatus } from "../src/AccountStatus.external.ts";
import { TermsAccepted } from "../src/Client/AcceptTerms.command.ts";
import { ErasedThrough, accountCaseTimings } from "../src/Client/AccountCase.ts";
import { AccountCaseAlert } from "../src/Client/AccountCaseAlert.external.ts";
import { CaseErasureResult, CaseStore } from "../src/Client/CaseStore.external.ts";
import { ChurnClient, Churned } from "../src/Client/ChurnClient.command.ts";
import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { ClientOnboardingState } from "../src/Client/ClientOnboardingState.ts";
import { OnboardingCompleted } from "../src/Client/CompleteOnboarding.command.ts";
import { AccountDeletionRequested } from "../src/Client/DeleteAccount.command.ts";
import { ExpireWorkflow, WorkflowExpired } from "../src/Client/ExpireWorkflow.command.ts";
import { Generation } from "../src/Client/Generation.ts";
import { OnboardingResumed } from "../src/Client/OnboardingResumed.event.ts";
import { ReminderMail } from "../src/Client/ReminderMail.external.ts";
import { ReminderOffsets } from "../src/Client/ReminderOffsets.ts";
import { ProfileSaved } from "../src/Client/SaveProfile.command.ts";
import { OnboardingStarted, StartOnboarding } from "../src/Client/StartOnboarding.command.ts";
import { RemindersStopped } from "../src/Client/StopReminders.command.ts";
import { OnboardingSubmitted } from "../src/Client/Submit.command.ts";
import { CurrentActor } from "../src/CurrentActor.context.ts";
import { Onboarding, onboardingHandlers } from "../src/Onboarding.model.ts";
import type { Profile } from "../src/Profile.ts";
import type { Progress } from "../src/Progress.ts";
import { UserId } from "../src/UserId.ts";

const story = Story.make(Onboarding, {
  layer: onboardingHandlers("record", accountCaseTimings).pipe(Layer.provide(ReminderOffsets.layer)),
  stub: [AccountStatus, ReminderMail, AccountCaseAlert, CaseStore],
});

const sam = ClientOnboarding.ref("u-sam");

const at = (iso: string) => DateTime.makeUnsafe(iso);

const profile: Profile = { displayName: "Sam", countryCode: "MT" };

const startedAt = at("2026-10-27T08:30:00Z");

const churnedAt = at("2026-11-27T09:00:00Z");

const expiredAt = at("2027-01-27T09:00:00Z");

const { NotStarted, NeedsTerms } = ClientOnboardingState.cases;

const expire = (generation: number) =>
  Story.when(ExpireWorkflow.make({ userId: sam.id, generation: Generation.make(generation) }));

const erased = CaseErasureResult.cases.Erased.make({
  counts: { events: 2, receipts: 1, outbox: 0, scheduled: 0, inbox: 0 },
});

const erasedThrough = (through: number, generation: number) =>
  [
    Story.call(CaseStore.eraseChurn, {
      userId: UserId.make("u-sam"),
      through: ErasedThrough.make(through),
      generation: Generation.make(generation),
    }),
    Story.succeed(CaseStore.eraseChurn, erased),
  ] as const;

describe("ExpireWorkflow", () => {
  it.effect(
    "expires a churned workflow of its generation to NotStarted, keeping the stopped reminders and no profile",
    () =>
      story(
        Story.given(
          sam,
          OnboardingStarted.make({ at: startedAt }),
          ProfileSaved.make({ profile }),
          RemindersStopped.make({ at: startedAt }),
          Churned.make({ at: churnedAt }),
        ),
        Story.clock("2027-01-27T09:00:00Z"),
        expire(2),
        Story.then(sam, WorkflowExpired.make({ generation: Generation.make(2), at: expiredAt })),
        ...erasedThrough(5, 2),
        Story.state(sam, (state) => expect(state).toStrictEqual(NotStarted.make({ reminders: "stopped" }))),
      ),
  );

  it.effect(
    "expires an incomplete workflow of its generation whose churn has not fired, and a late churn records nothing",
    () =>
      story(
        Story.given(sam, OnboardingStarted.make({ at: startedAt }), ProfileSaved.make({ profile })),
        Story.clock("2027-01-27T09:00:00Z"),
        expire(2),
        Story.then(sam, WorkflowExpired.make({ generation: Generation.make(2), at: expiredAt })),
        ...erasedThrough(3, 2),
        Story.when(ChurnClient.make({ userId: sam.id, generation: Generation.make(2) })),
        Story.then(sam),
        Story.state(sam, (state) => expect(state).toStrictEqual(NotStarted.make({ reminders: "active" }))),
      ),
  );

  it.effect("records nothing for an earlier generation, after a resume or a later step", () =>
    story(
      Story.given(sam, OnboardingStarted.make({ at: startedAt }), Churned.make({ at: churnedAt })),
      Story.given(sam, OnboardingResumed.make({ at: churnedAt })),
      expire(1),
      Story.then(sam),
      Story.given(sam, ProfileSaved.make({ profile })),
      expire(3),
      Story.then(sam),
      Story.state(sam, (state) => expect(state._tag).toBe("NeedsTerms")),
    ),
  );

  it.effect("records nothing for an earlier generation of a workflow that churned again, then expires the latest", () =>
    story(
      Story.given(sam, OnboardingStarted.make({ at: startedAt }), Churned.make({ at: churnedAt })),
      Story.given(sam, OnboardingResumed.make({ at: churnedAt }), ProfileSaved.make({ profile })),
      Story.given(sam, Churned.make({ at: churnedAt })),
      Story.clock("2027-01-27T09:00:00Z"),
      expire(1),
      Story.then(sam),
      expire(3),
      Story.then(sam),
      Story.state(sam, (state) =>
        expect(state).toStrictEqual(
          ClientOnboardingState.cases.Churned.make({
            churnedAt,
            resume: NeedsTerms.make({ profile, generation: Generation.make(4), reminders: "active" }),
          }),
        ),
      ),
      expire(4),
      Story.then(sam, WorkflowExpired.make({ generation: Generation.make(4), at: expiredAt })),
      ...erasedThrough(6, 4),
    ),
  );

  it.effect("records nothing once the workflow is submitted, completed or deleted, nor before it starts", () =>
    story(
      expire(0),
      Story.then(sam),
      Story.given(sam, ProfileSaved.make({ profile }), TermsAccepted.make({ at: startedAt })),
      Story.given(sam, OnboardingSubmitted.make({ at: startedAt })),
      expire(2),
      Story.then(sam),
      Story.given(sam, OnboardingCompleted.make({ at: startedAt })),
      expire(2),
      Story.then(sam),
      Story.given(sam, AccountDeletionRequested.make({ at: churnedAt })),
      expire(2),
      Story.then(sam),
      Story.state(sam, (state) => expect(state._tag).toBe("Deleted")),
    ),
  );

  it.effect("lets the client start again after the expiry", () =>
    story(
      Story.given(sam, OnboardingStarted.make({ at: startedAt }), Churned.make({ at: churnedAt })),
      Story.clock("2027-01-27T09:00:00Z"),
      expire(1),
      Story.then(sam, WorkflowExpired.make({ generation: Generation.make(1), at: expiredAt })),
      ...erasedThrough(3, 1),
      Story.provide(CurrentActor, { userId: "u-sam", role: "client", status: "created" }),
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.then(sam, OnboardingStarted.make({ at: expiredAt })),
      Story.replied<Progress>({ state: "in-progress", next: ["profile"] }),
    ),
  );
});
