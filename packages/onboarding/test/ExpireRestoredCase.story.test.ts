import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";

import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";

import { AccountStatus } from "../src/AccountStatus.external.ts";
import { TermsAccepted } from "../src/Client/AcceptTerms.command.ts";
import { AccountCaseSeq, ErasedThrough, accountCaseTimings } from "../src/Client/AccountCase.ts";
import { AccountCaseAlert } from "../src/Client/AccountCaseAlert.external.ts";
import { firstAttempt } from "../src/Client/AccountWriteOutcome.ts";
import { CaseReapplyAuthority } from "../src/Client/CaseReapplyAuthority.context.ts";
import { CaseErasureResult, CaseStore } from "../src/Client/CaseStore.external.ts";
import { Churned } from "../src/Client/ChurnClient.command.ts";
import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { ClientOnboardingState } from "../src/Client/ClientOnboardingState.ts";
import { OnboardingCompleted } from "../src/Client/CompleteOnboarding.command.ts";
import { CaseErased } from "../src/Client/ConfirmCaseErased.command.ts";
import { AccountCaseExpired } from "../src/Client/ExpireAccountCase.command.ts";
import { ExpireRestoredCase } from "../src/Client/ExpireRestoredCase.command.ts";
import { ReminderMail } from "../src/Client/ReminderMail.external.ts";
import { ReminderOffsets } from "../src/Client/ReminderOffsets.ts";
import { AccountResolutionRequired } from "../src/Client/RequireAccountResolution.command.ts";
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

const termsAt = at("2026-10-27T09:00:00Z");

const submittedAt = at("2026-10-27T10:00:00Z");

const openedSeq = AccountCaseSeq.make(5);

const openedAt = at("2026-10-27T10:00:05Z");

const reappliedAt = at("2026-12-01T09:00:00Z");

const reapplying = Story.provide(CaseReapplyAuthority, "reapply");

const expireRestored = ExpireRestoredCase.make({ openedSeq, openedAt });

const reExpired = AccountCaseExpired.make({ at: reappliedAt, openedSeq, openedAt, outcome: "unresolved" });

const counts = { events: 3, receipts: 0, outbox: 0, scheduled: 0, inbox: 0 };

describe("ExpireRestoredCase", () => {
  it.effect("expires a workflow restored to before the case opened, so CaseErasure erases it and starts it over", () =>
    story(
      Story.given(sam, RemindersStopped.make({ at: termsAt }), ProfileSaved.make({ profile })),
      reapplying,
      Story.clock("2026-12-01T09:00:00Z"),
      Story.when(sam, expireRestored),
      Story.then(sam, reExpired),
      Story.state(sam, (state) =>
        expect(state).toStrictEqual(
          ClientOnboardingState.cases.Expired.make({
            expiredAt: reappliedAt,
            caseOpenedAt: openedAt,
            erasedThrough: ErasedThrough.make(3),
            reminders: "stopped",
          }),
        ),
      ),
      Story.call(CaseStore.erase, {
        userId: UserId.make("u-sam"),
        through: ErasedThrough.make(3),
        openedSeq,
        openedAt,
        mode: "unresolved",
      }),
      Story.succeed(CaseStore.erase, CaseErasureResult.cases.Erased.make({ counts })),
      Story.call(AccountCaseAlert.raise, { stage: "expired", expiresAt: at("2026-11-26T10:00:05Z") }),
      Story.succeed(AccountCaseAlert.raise, undefined),
      Story.then(sam, CaseErased.make({ at: reappliedAt, through: ErasedThrough.make(3) })),
      Story.state(sam, (state) =>
        expect(state).toStrictEqual(ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" })),
      ),
    ),
  );

  it.effect("expires a submitted workflow restored to before its account write failed", () =>
    story(
      Story.given(
        sam,
        ProfileSaved.make({ profile }),
        TermsAccepted.make({ at: termsAt }),
        OnboardingSubmitted.make({ at: submittedAt }),
      ),
      reapplying,
      Story.clock("2026-12-01T09:00:00Z"),
      Story.when(sam, expireRestored),
      Story.then(sam, AccountCaseExpired.make({ at: reappliedAt, openedSeq, openedAt, outcome: "unresolved" })),
      Story.state(sam, (state) => expect(state._tag).toBe("Expired")),
      Story.call(CaseStore.erase, { through: ErasedThrough.make(4), mode: "unresolved" }),
      Story.succeed(CaseStore.erase, CaseErasureResult.cases.Behind.make({ version: 3 })),
      Story.then(sam),
    ),
  );

  it.effect("keeps a churned workflow's reminder preference when it expires it", () =>
    story(
      Story.given(
        sam,
        OnboardingStarted.make({ at: termsAt }),
        RemindersStopped.make({ at: termsAt }),
        Churned.make({ at: submittedAt }),
      ),
      reapplying,
      Story.clock("2026-12-01T09:00:00Z"),
      Story.when(sam, expireRestored),
      Story.then(sam, AccountCaseExpired.make({ at: reappliedAt, openedSeq, openedAt, outcome: "unresolved" })),
      Story.state(sam, (state) =>
        expect(state).toStrictEqual(
          ClientOnboardingState.cases.Expired.make({
            expiredAt: reappliedAt,
            caseOpenedAt: openedAt,
            erasedThrough: ErasedThrough.make(4),
            reminders: "stopped",
          }),
        ),
      ),
      Story.call(CaseStore.erase, { through: ErasedThrough.make(4), mode: "unresolved" }),
      Story.succeed(CaseStore.erase, CaseErasureResult.cases.Behind.make({ version: 3 })),
      Story.then(sam),
    ),
  );

  it.effect("records nothing for a workflow that holds nothing, still holds the case, completed or expired", () =>
    story(
      reapplying,
      Story.clock("2026-12-01T09:00:00Z"),
      Story.when(sam, expireRestored),
      Story.then(sam),
      Story.given(
        sam,
        ProfileSaved.make({ profile }),
        RemindersStopped.make({ at: termsAt }),
        TermsAccepted.make({ at: termsAt }),
        OnboardingSubmitted.make({ at: submittedAt }),
        AccountResolutionRequired.make({ at: openedAt, attempt: firstAttempt, reason: "missing-user" }),
      ),
      Story.when(sam, expireRestored),
      Story.then(sam),
      Story.state(sam, (state) => expect(state._tag).toBe("Finishing")),
      Story.given(sam, OnboardingCompleted.make({ at: openedAt })),
      Story.when(sam, expireRestored),
      Story.then(sam),
      Story.state(sam, (state) => expect(state._tag).toBe("Completed")),
    ),
  );
});
