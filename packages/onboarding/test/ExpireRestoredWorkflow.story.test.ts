import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";

import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";

import { AccountStatus } from "../src/AccountStatus.external.ts";
import { TermsAccepted } from "../src/Client/AcceptTerms.command.ts";
import { ErasedThrough, accountCaseTimings } from "../src/Client/AccountCase.ts";
import { AccountCaseAlert } from "../src/Client/AccountCaseAlert.external.ts";
import { CaseReapplyAuthority } from "../src/Client/CaseReapplyAuthority.context.ts";
import { CaseErasureResult, CaseStore } from "../src/Client/CaseStore.external.ts";
import { Churned } from "../src/Client/ChurnClient.command.ts";
import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { ClientOnboardingState } from "../src/Client/ClientOnboardingState.ts";
import { OnboardingCompleted } from "../src/Client/CompleteOnboarding.command.ts";
import { AccountDeletionRequested } from "../src/Client/DeleteAccount.command.ts";
import { ExpireRestoredWorkflow } from "../src/Client/ExpireRestoredWorkflow.command.ts";
import { WorkflowExpired } from "../src/Client/ExpireWorkflow.command.ts";
import { Generation } from "../src/Client/Generation.ts";
import { ReminderMail } from "../src/Client/ReminderMail.external.ts";
import { ReminderOffsets } from "../src/Client/ReminderOffsets.ts";
import { ProfileSaved } from "../src/Client/SaveProfile.command.ts";
import { OnboardingStarted } from "../src/Client/StartOnboarding.command.ts";
import { RemindersStopped } from "../src/Client/StopReminders.command.ts";
import { OnboardingSubmitted } from "../src/Client/Submit.command.ts";
import { Onboarding, onboardingHandlers } from "../src/Onboarding.model.ts";
import type { Profile } from "../src/Profile.ts";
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

const reappliedAt = at("2026-12-01T09:00:00Z");

const reapplying = Story.provide(CaseReapplyAuthority, "reapply");

const expireRestored = (through: number) =>
  Story.when(ExpireRestoredWorkflow.make({ userId: sam.id, through: ErasedThrough.make(through) }));

const { NotStarted } = ClientOnboardingState.cases;

const erasedThrough = (through: number, generation: number) =>
  [
    Story.call(CaseStore.eraseChurn, {
      userId: UserId.make("u-sam"),
      through: ErasedThrough.make(through),
      generation: Generation.make(generation),
    }),
    Story.succeed(
      CaseStore.eraseChurn,
      CaseErasureResult.cases.Erased.make({ counts: { events: 2, receipts: 0, outbox: 0, scheduled: 0, inbox: 0 } }),
    ),
  ] as const;

describe("ExpireRestoredWorkflow", () => {
  it.effect(
    "expires a churned workflow restored before its expiry, under its own generation, keeping its preference",
    () =>
      story(
        Story.given(
          sam,
          OnboardingStarted.make({ at: startedAt }),
          ProfileSaved.make({ profile }),
          RemindersStopped.make({ at: startedAt }),
          Churned.make({ at: churnedAt }),
        ),
        reapplying,
        Story.clock("2026-12-01T09:00:00Z"),
        expireRestored(6),
        Story.then(sam, WorkflowExpired.make({ generation: Generation.make(2), at: reappliedAt })),
        ...erasedThrough(5, 2),
        Story.state(sam, (state) => expect(state).toStrictEqual(NotStarted.make({ reminders: "stopped" }))),
      ),
  );

  it.effect("expires an incomplete workflow restored to an earlier generation than the erased one", () =>
    story(
      Story.given(sam, OnboardingStarted.make({ at: startedAt })),
      reapplying,
      Story.clock("2026-12-01T09:00:00Z"),
      expireRestored(4),
      Story.then(sam, WorkflowExpired.make({ generation: Generation.make(1), at: reappliedAt })),
      ...erasedThrough(2, 1),
      Story.state(sam, (state) => expect(state).toStrictEqual(NotStarted.make({ reminders: "active" }))),
    ),
  );

  it.effect("records nothing for a workflow whose generation started after the erased expiry it names", () =>
    story(
      Story.given(sam, OnboardingStarted.make({ at: startedAt }), ProfileSaved.make({ profile })),
      reapplying,
      Story.clock("2026-12-01T09:00:00Z"),
      expireRestored(1),
      Story.then(sam),
      Story.state(sam, (state) => expect(state._tag).toBe("NeedsTerms")),
      expireRestored(2),
      Story.then(sam, WorkflowExpired.make({ generation: Generation.make(2), at: reappliedAt })),
      ...erasedThrough(3, 2),
    ),
  );

  it.effect("records nothing before the workflow starts, once it is submitted, completed or deleted", () =>
    story(
      reapplying,
      expireRestored(9),
      Story.then(sam),
      Story.given(sam, ProfileSaved.make({ profile }), TermsAccepted.make({ at: startedAt })),
      Story.given(sam, OnboardingSubmitted.make({ at: startedAt })),
      expireRestored(9),
      Story.then(sam),
      Story.given(sam, OnboardingCompleted.make({ at: startedAt })),
      expireRestored(9),
      Story.then(sam),
      Story.given(sam, AccountDeletionRequested.make({ at: churnedAt })),
      expireRestored(9),
      Story.then(sam),
      Story.state(sam, (state) => expect(state._tag).toBe("Deleted")),
    ),
  );
});
