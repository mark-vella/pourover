import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import * as Record from "effect/Record";

import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";

import type { Actor } from "@pourover/auth/Identity";

import { AccountStatus } from "../src/AccountStatus.external.ts";
import { AbandonAccountResolution } from "../src/Client/AbandonAccountResolution.command.ts";
import { AcceptTerms, TermsAccepted } from "../src/Client/AcceptTerms.command.ts";
import * as AccountCase from "../src/Client/AccountCase.ts";
import { AccountCaseAlert } from "../src/Client/AccountCaseAlert.external.ts";
import { AccountResolutionAuthority } from "../src/Client/AccountResolutionAuthority.context.ts";
import { AccountResolutionRequestId, firstAttempt } from "../src/Client/AccountWriteOutcome.ts";
import { CaseReapplyAuthority } from "../src/Client/CaseReapplyAuthority.context.ts";
import { CaseErasureResult, CaseStore } from "../src/Client/CaseStore.external.ts";
import { ChurnClient, Churned } from "../src/Client/ChurnClient.command.ts";
import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { ClientOnboardingState } from "../src/Client/ClientOnboardingState.ts";
import { CompleteOnboarding, OnboardingCompleted } from "../src/Client/CompleteOnboarding.command.ts";
import { ConfirmCaseErased } from "../src/Client/ConfirmCaseErased.command.ts";
import { AccountDeletionRequested, DeleteAccount } from "../src/Client/DeleteAccount.command.ts";
import { DeleteClientAccount } from "../src/Client/DeleteClientAccount.command.ts";
import { DeleteRestoredAccount } from "../src/Client/DeleteRestoredAccount.command.ts";
import { AccountCaseExpired, ExpireAccountCase } from "../src/Client/ExpireAccountCase.command.ts";
import { ExpireRestoredCase } from "../src/Client/ExpireRestoredCase.command.ts";
import { ExpireRestoredWorkflow } from "../src/Client/ExpireRestoredWorkflow.command.ts";
import { ExpireWorkflow } from "../src/Client/ExpireWorkflow.command.ts";
import { Generation } from "../src/Client/Generation.ts";
import { MaintenanceDeletionAuthority } from "../src/Client/MaintenanceDeletionAuthority.context.ts";
import { MaintenanceNotApplicable } from "../src/Client/MaintenanceNotApplicable.rejection.ts";
import { MaintenanceRequestId, maintenanceCommandIdOf } from "../src/Client/MaintenanceRequestId.ts";
import { ReauthenticationRequired } from "../src/Client/ReauthenticationRequired.rejection.ts";
import { RecheckAccountWrite } from "../src/Client/RecheckAccountWrite.command.ts";
import { RemindClient } from "../src/Client/RemindClient.command.ts";
import { ReminderMail } from "../src/Client/ReminderMail.external.ts";
import { ReminderOffsets } from "../src/Client/ReminderOffsets.ts";
import { AccountResolutionRequired, RequireAccountResolution } from "../src/Client/RequireAccountResolution.command.ts";
import { ResolveAccountResolution } from "../src/Client/ResolveAccountResolution.command.ts";
import { RetryAccountResolution } from "../src/Client/RetryAccountResolution.command.ts";
import { ReviewAccountCase } from "../src/Client/ReviewAccountCase.command.ts";
import { ProfileSaved, SaveProfile } from "../src/Client/SaveProfile.command.ts";
import { OnboardingStarted, StartOnboarding } from "../src/Client/StartOnboarding.command.ts";
import { StopReminders } from "../src/Client/StopReminders.command.ts";
import { OnboardingSubmitted, Submit } from "../src/Client/Submit.command.ts";
import { CurrentActor } from "../src/CurrentActor.context.ts";
import { Onboarding, onboardingHandlers } from "../src/Onboarding.model.ts";
import { OnboardingForbidden } from "../src/OnboardingForbidden.rejection.ts";
import type { Profile } from "../src/Profile.ts";
import type { Progress, Step } from "../src/Progress.ts";
import { StepNotAllowed } from "../src/StepNotAllowed.rejection.ts";
import { UserId } from "../src/UserId.ts";

const story = Story.make(Onboarding, {
  layer: onboardingHandlers("record", AccountCase.accountCaseTimings).pipe(Layer.provide(ReminderOffsets.layer)),
  stub: [AccountStatus, ReminderMail, AccountCaseAlert, CaseStore],
});

const sam = ClientOnboarding.ref("u-sam");

const actor = (userId: string): Actor => ({ userId, role: "client", status: "created" });

const asSam = Story.provide(CurrentActor, actor("u-sam"));

const signedInAs = (userId: string, iso: string) =>
  Story.provide(CurrentActor, { ...actor(userId), sessionStartedAt: DateTime.makeUnsafe(iso) });

const asSamSignedIn = signedInAs("u-sam", "2026-11-02T08:55:00Z");

const at = (iso: string) => DateTime.makeUnsafe(iso);

const profile: Profile = { displayName: "Sam", countryCode: "MT" };

const termsAt = at("2026-10-27T09:00:00Z");

const submittedAt = at("2026-10-27T10:00:00Z");

const openedAt = at("2026-10-27T10:00:05Z");

const requestedAt = at("2026-11-02T09:00:00Z");

const samId = UserId.make("u-sam");

const erased = CaseErasureResult.cases.Erased.make({
  counts: { events: 4, receipts: 1, outbox: 1, scheduled: 4, inbox: 2 },
});

const deleted = (erasedThrough: number) =>
  ClientOnboardingState.cases.Deleted.make({
    requestedAt,
    erasedThrough: AccountCase.ErasedThrough.make(erasedThrough),
  });

const submitted = [
  ProfileSaved.make({ profile }),
  TermsAccepted.make({ at: termsAt }),
  OnboardingSubmitted.make({ at: submittedAt }),
];

const everyState = {
  NotStarted: [],
  NeedsProfile: [OnboardingStarted.make({ at: termsAt })],
  NeedsTerms: [ProfileSaved.make({ profile })],
  ReadyToSubmit: [ProfileSaved.make({ profile }), TermsAccepted.make({ at: termsAt })],
  Finishing: submitted,
  Completed: [...submitted, OnboardingCompleted.make({ at: submittedAt })],
  Churned: [ProfileSaved.make({ profile }), Churned.make({ at: submittedAt })],
  Expired: [
    ...submitted,
    AccountResolutionRequired.make({ at: openedAt, attempt: firstAttempt, reason: "missing-user" }),
    AccountCaseExpired.make({
      at: openedAt,
      openedSeq: AccountCase.AccountCaseSeq.make(4),
      openedAt,
      outcome: "unresolved",
    }),
  ],
} satisfies { readonly [T in Exclude<ClientOnboardingState["_tag"], "Deleted">]: ReadonlyArray<unknown> };

const refusedInDeleted = (step: Step) => StepNotAllowed.make({ step, progress: { state: "not-started", next: [] } });

describe("DeleteAccount", () => {
  for (const [tag, events] of Record.toEntries(everyState)) {
    it.effect(`from ${tag}, records the request, erases the history through it, then deletes the auth user`, () =>
      story(
        Story.given(sam, ...events),
        asSamSignedIn,
        Story.clock("2026-11-02T09:00:00Z"),
        Story.when(DeleteAccount.make({ userId: sam.id })),
        Story.then(sam, AccountDeletionRequested.make({ at: requestedAt })),
        Story.replied<Progress>({ state: "not-started", next: [] }),
        Story.state(sam, (state) => expect(state).toStrictEqual(deleted(events.length + 1))),
        Story.call(CaseStore.eraseDeletion, {
          userId: samId,
          through: AccountCase.ErasedThrough.make(events.length + 1),
          requestedAt,
        }),
        Story.succeed(CaseStore.eraseDeletion, erased),
        Story.call(AccountStatus.deleteAuthUser, { userId: samId }),
        Story.succeed(AccountStatus.deleteAuthUser, undefined),
        Story.then(sam),
        Story.state(sam, (state) => expect(state).toStrictEqual(deleted(events.length + 1))),
      ),
    );
  }

  it.effect("records nothing for a repeated request, and refuses another client's in Deleted", () =>
    story(
      Story.given(sam, ProfileSaved.make({ profile }), AccountDeletionRequested.make({ at: requestedAt })),
      Story.provide(CurrentActor, actor("u-alex")),
      Story.clock("2026-11-03T09:00:00Z"),
      Story.when(DeleteAccount.make({ userId: sam.id })),
      Story.rejected(OnboardingForbidden.make({})),
      asSam,
      Story.when(DeleteAccount.make({ userId: sam.id })),
      Story.then(sam),
      Story.state(sam, (state) => expect(state).toStrictEqual(deleted(2))),
    ),
  );

  it.effect("refuses another client's request before the deletion, recording nothing", () =>
    story(
      Story.given(sam, ProfileSaved.make({ profile })),
      signedInAs("u-alex", "2026-11-02T08:59:00Z"),
      Story.clock("2026-11-02T09:00:00Z"),
      Story.when(DeleteAccount.make({ userId: sam.id })),
      Story.rejected(OnboardingForbidden.make({})),
      Story.then(sam),
    ),
  );

  for (const [elapsed, signedInAt] of [
    ["9 minutes 59 seconds", "2026-11-02T08:50:01Z"],
    ["exactly 10 minutes", "2026-11-02T08:50:00Z"],
  ] as const) {
    it.effect(`deletes ${elapsed} after the session signed in`, () =>
      story(
        Story.given(sam, ProfileSaved.make({ profile })),
        signedInAs("u-sam", signedInAt),
        Story.clock("2026-11-02T09:00:00Z"),
        Story.when(DeleteAccount.make({ userId: sam.id })),
        Story.then(sam, AccountDeletionRequested.make({ at: requestedAt })),
        Story.call(CaseStore.eraseDeletion, { userId: samId, through: AccountCase.ErasedThrough.make(2), requestedAt }),
        Story.succeed(CaseStore.eraseDeletion, erased),
        Story.call(AccountStatus.deleteAuthUser, { userId: samId }),
        Story.succeed(AccountStatus.deleteAuthUser, undefined),
        Story.then(sam),
      ),
    );
  }

  it.effect("refuses 10 minutes 1 second after the session signed in, recording nothing", () =>
    story(
      Story.given(sam, ProfileSaved.make({ profile })),
      signedInAs("u-sam", "2026-11-02T08:49:59Z"),
      Story.clock("2026-11-02T09:00:00Z"),
      Story.when(DeleteAccount.make({ userId: sam.id })),
      Story.rejected(ReauthenticationRequired.make({})),
      Story.then(sam),
      Story.state(sam, (state) => expect(state._tag).toBe("NeedsTerms")),
    ),
  );

  it.effect("refuses a session with no recorded sign-in, such as an impersonated one, recording nothing", () =>
    story(
      Story.given(sam, ProfileSaved.make({ profile })),
      asSam,
      Story.clock("2026-11-02T09:00:00Z"),
      Story.when(DeleteAccount.make({ userId: sam.id })),
      Story.rejected(ReauthenticationRequired.make({})),
      Story.then(sam),
    ),
  );

  it.effect("answers a stale session's repeat in Deleted as already deleted, rejecting nothing", () =>
    story(
      Story.given(sam, ProfileSaved.make({ profile }), AccountDeletionRequested.make({ at: requestedAt })),
      signedInAs("u-sam", "2026-11-01T09:00:00Z"),
      Story.clock("2026-11-03T09:00:00Z"),
      Story.when(DeleteAccount.make({ userId: sam.id })),
      Story.then(sam),
      Story.replied<Progress>({ state: "not-started", next: [] }),
    ),
  );
});

type DeletionReply = typeof DeleteClientAccount.reply.Type;

describe("DeleteClientAccount", () => {
  const request = MaintenanceRequestId.make("1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d");
  const byOwner = Story.provide(MaintenanceDeletionAuthority, "maintenance");
  const deleteBy = DeleteClientAccount.make({ userId: sam.id, requestId: request });
  const sentBy = { commandId: maintenanceCommandIdOf(request) };

  for (const [tag, events] of Record.toEntries(everyState)) {
    it.effect(
      `from ${tag}, records the client's own request, erases the history through it, then deletes the auth user`,
      () =>
        story(
          Story.given(sam, ...events),
          byOwner,
          Story.clock("2026-11-02T09:00:00Z"),
          Story.when(deleteBy, sentBy),
          Story.then(sam, AccountDeletionRequested.make({ at: requestedAt })),
          Story.replied<DeletionReply>({ outcome: "deleted", requestedAt }),
          Story.state(sam, (state) => expect(state).toStrictEqual(deleted(events.length + 1))),
          Story.call(CaseStore.eraseDeletion, {
            userId: samId,
            through: AccountCase.ErasedThrough.make(events.length + 1),
            requestedAt,
          }),
          Story.succeed(CaseStore.eraseDeletion, erased),
          Story.call(AccountStatus.deleteAuthUser, { userId: samId }),
          Story.succeed(AccountStatus.deleteAuthUser, undefined),
          Story.then(sam),
        ),
    );
  }

  it.effect("records nothing for an account the client already deleted, and replies when that was", () =>
    story(
      Story.given(sam, ProfileSaved.make({ profile }), AccountDeletionRequested.make({ at: requestedAt })),
      byOwner,
      Story.clock("2026-11-03T09:00:00Z"),
      Story.when(deleteBy, sentBy),
      Story.then(sam),
      Story.replied<DeletionReply>({ outcome: "already-deleted", requestedAt }),
      Story.state(sam, (state) => expect(state).toStrictEqual(deleted(2))),
    ),
  );
});

describe("ClientOnboarding in Deleted", () => {
  const generation = Generation.make(1);
  const openedSeq = AccountCase.AccountCaseSeq.make(4);
  const request = MaintenanceRequestId.make("0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");
  const requestId = AccountResolutionRequestId.make("operator-1");

  it.effect("refuses each step that would change progress and records nothing for a start or a stop", () =>
    story(
      Story.given(sam, OnboardingStarted.make({ at: termsAt }), AccountDeletionRequested.make({ at: requestedAt })),
      asSam,
      Story.when(StartOnboarding.make({ userId: sam.id })),
      Story.then(sam),
      Story.replied<Progress>({ state: "not-started", next: [] }),
      Story.when(StopReminders.make({ userId: sam.id })),
      Story.then(sam),
      Story.when(SaveProfile.make({ userId: sam.id, profile })),
      Story.rejected(refusedInDeleted("profile")),
      Story.when(AcceptTerms.make({ userId: sam.id })),
      Story.rejected(refusedInDeleted("terms")),
      Story.when(Submit.make({ userId: sam.id })),
      Story.rejected(refusedInDeleted("submit")),
      Story.state(sam, (state) => expect(state).toStrictEqual(deleted(2))),
    ),
  );

  it.effect("records nothing for any scheduled command, resolution or reapply, and refuses maintenance", () =>
    story(
      Story.given(sam, ...submitted, AccountDeletionRequested.make({ at: requestedAt })),
      Story.provide(AccountResolutionAuthority, "record"),
      Story.provide(CaseReapplyAuthority, "reapply"),
      Story.when(CompleteOnboarding.make({ userId: sam.id, attempt: firstAttempt })),
      Story.then(sam),
      Story.when(RecheckAccountWrite.make({ userId: sam.id })),
      Story.then(sam),
      Story.when(RemindClient.make({ userId: sam.id, stage: "12h", generation })),
      Story.then(sam),
      Story.when(ChurnClient.make({ userId: sam.id, generation })),
      Story.then(sam),
      Story.when(ExpireWorkflow.make({ userId: sam.id, generation })),
      Story.then(sam),
      Story.when(ReviewAccountCase.make({ userId: sam.id, stage: "review", openedSeq })),
      Story.then(sam),
      Story.when(ExpireAccountCase.make({ userId: sam.id, openedSeq })),
      Story.then(sam),
      Story.when(ExpireRestoredCase.make({ userId: sam.id, openedSeq, openedAt })),
      Story.then(sam),
      Story.when(ExpireRestoredWorkflow.make({ userId: sam.id, through: AccountCase.ErasedThrough.make(4) })),
      Story.then(sam),
      Story.when(DeleteRestoredAccount.make({ userId: sam.id, requestedAt: openedAt })),
      Story.then(sam),
      Story.when(ConfirmCaseErased.make({ userId: sam.id, through: AccountCase.ErasedThrough.make(4) })),
      Story.then(sam),
      Story.when(RequireAccountResolution.make({ userId: sam.id, attempt: firstAttempt, reason: "missing-user" })),
      Story.then(sam),
      Story.when(RetryAccountResolution.make({ userId: sam.id, attempt: firstAttempt, requestId })),
      Story.then(sam),
      Story.when(AbandonAccountResolution.make({ userId: sam.id, attempt: firstAttempt, requestId })),
      Story.then(sam),
      Story.when(
        ResolveAccountResolution.make({ userId: sam.id, action: "retry", attempt: firstAttempt, requestId: request }),
        {
          commandId: maintenanceCommandIdOf(request),
        },
      ),
      Story.rejected(MaintenanceNotApplicable.make({})),
      Story.state(sam, (state) => expect(state).toStrictEqual(deleted(4))),
    ),
  );
});
