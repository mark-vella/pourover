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
import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { ClientOnboardingState } from "../src/Client/ClientOnboardingState.ts";
import { AccountDeletionRequested } from "../src/Client/DeleteAccount.command.ts";
import { DeleteRestoredAccount } from "../src/Client/DeleteRestoredAccount.command.ts";
import { ReminderMail } from "../src/Client/ReminderMail.external.ts";
import { ReminderOffsets } from "../src/Client/ReminderOffsets.ts";
import { ProfileSaved } from "../src/Client/SaveProfile.command.ts";
import { Onboarding, onboardingHandlers } from "../src/Onboarding.model.ts";
import type { Profile } from "../src/Profile.ts";
import { UserId } from "../src/UserId.ts";

const story = Story.make(Onboarding, {
  layer: onboardingHandlers("record", accountCaseTimings).pipe(Layer.provide(ReminderOffsets.layer)),
  stub: [AccountStatus, ReminderMail, AccountCaseAlert, CaseStore],
});

const sam = ClientOnboarding.ref("u-sam");

const samId = UserId.make("u-sam");

const at = (iso: string) => DateTime.makeUnsafe(iso);

const profile: Profile = { displayName: "Sam", countryCode: "MT" };

const requestedAt = at("2026-11-02T09:00:00Z");

const deleteRestored = DeleteRestoredAccount.make({ userId: sam.id, requestedAt });

const reapplying = Story.provide(CaseReapplyAuthority, "reapply");

const erased = CaseErasureResult.cases.Erased.make({
  counts: { events: 3, receipts: 0, outbox: 0, scheduled: 0, inbox: 0 },
});

const deleted = (erasedThrough: number) =>
  ClientOnboardingState.cases.Deleted.make({ requestedAt, erasedThrough: ErasedThrough.make(erasedThrough) });

describe("DeleteRestoredAccount", () => {
  it.effect(
    "deletes a workflow restored to before its deletion under the request's own time, so CaseErasure erases it and deletes the auth user",
    () =>
      story(
        Story.given(sam, ProfileSaved.make({ profile }), TermsAccepted.make({ at: requestedAt })),
        reapplying,
        Story.clock("2026-12-01T09:00:00Z"),
        Story.when(deleteRestored),
        Story.then(sam, AccountDeletionRequested.make({ at: requestedAt })),
        Story.state(sam, (state) => expect(state).toStrictEqual(deleted(3))),
        Story.call(CaseStore.eraseDeletion, { userId: samId, through: ErasedThrough.make(3), requestedAt }),
        Story.succeed(CaseStore.eraseDeletion, erased),
        Story.call(AccountStatus.deleteAuthUser, { userId: samId }),
        Story.succeed(AccountStatus.deleteAuthUser, undefined),
        Story.then(sam),
      ),
  );

  it.effect("records nothing for a workflow that is already deleted", () =>
    story(
      Story.given(sam, ProfileSaved.make({ profile }), AccountDeletionRequested.make({ at: requestedAt })),
      reapplying,
      Story.clock("2026-12-01T09:00:00Z"),
      Story.when(DeleteRestoredAccount.make({ userId: sam.id, requestedAt: at("2026-11-30T09:00:00Z") })),
      Story.then(sam),
      Story.state(sam, (state) => expect(state).toStrictEqual(deleted(2))),
    ),
  );
});
