import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";
import * as InMemory from "@alchemy.run/domain/InMemory";
import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";

import type { Actor } from "@pourover/auth/Identity";

import { AccountNotWritable, AccountStatus } from "../src/AccountStatus.external.ts";
import { AccountWriteAbandoned } from "../src/Client/AbandonAccountResolution.command.ts";
import { AcceptTerms, TermsAccepted } from "../src/Client/AcceptTerms.command.ts";
import * as AccountCase from "../src/Client/AccountCase.ts";
import { AccountCaseAlert } from "../src/Client/AccountCaseAlert.external.ts";
import { AccountResolutionAuthority } from "../src/Client/AccountResolutionAuthority.context.ts";
import { AccountResolutionDisabled } from "../src/Client/AccountResolutionDisabled.rejection.ts";
import * as AccountWriteOutcome from "../src/Client/AccountWriteOutcome.ts";
import { CaseStore } from "../src/Client/CaseStore.external.ts";
import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { ClientOnboardingState } from "../src/Client/ClientOnboardingState.ts";
import { OnboardingCompleted } from "../src/Client/CompleteOnboarding.command.ts";
import { MaintenanceNotApplicable } from "../src/Client/MaintenanceNotApplicable.rejection.ts";
import { MaintenanceRequestId, maintenanceCommandIdOf } from "../src/Client/MaintenanceRequestId.ts";
import { MaintenanceTargetMissing } from "../src/Client/MaintenanceTargetMissing.rejection.ts";
import { ReminderMail } from "../src/Client/ReminderMail.external.ts";
import { ReminderOffsets } from "../src/Client/ReminderOffsets.ts";
import { AccountResolutionRequired, RequireAccountResolution } from "../src/Client/RequireAccountResolution.command.ts";
import { MaintenanceDecision, ResolveAccountResolution } from "../src/Client/ResolveAccountResolution.command.ts";
import { AccountWriteRetried } from "../src/Client/RetryAccountResolution.command.ts";
import { ProfileSaved, SaveProfile } from "../src/Client/SaveProfile.command.ts";
import { OnboardingSubmitted, Submit } from "../src/Client/Submit.command.ts";
import { CurrentActor } from "../src/CurrentActor.context.ts";
import { Onboarding, onboardingHandlers } from "../src/Onboarding.model.ts";
import type { Profile } from "../src/Profile.ts";
import { UserId } from "../src/UserId.ts";
import { erasesEveryCase } from "./erasesEveryCase.ts";
import { settle } from "./settle.ts";

const story = Story.make(Onboarding, {
  layer: onboardingHandlers("record", AccountCase.accountCaseTimings).pipe(Layer.provide(ReminderOffsets.layer)),
  stub: [AccountStatus, ReminderMail, AccountCaseAlert, CaseStore],
});

const sam = ClientOnboarding.ref("u-sam");

const profile: Profile = { displayName: "Sam", countryCode: "MT" };

const termsAt = DateTime.makeUnsafe("2026-10-27T09:00:00Z");

const submittedAt = DateTime.makeUnsafe("2026-10-27T10:00:00Z");

const requiredAt = DateTime.makeUnsafe("2026-10-27T10:00:05Z");

const decidedAt = DateTime.makeUnsafe("2026-10-28T09:00:00Z");

const secondAttempt = AccountWriteOutcome.AccountWriteAttempt.make(2);

const request = MaintenanceRequestId.make("0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");

const otherRequest = MaintenanceRequestId.make("6a7b8c9d-0e1f-4a2b-9c3d-4e5f6a7b8c9d");

const sentAs = (requestId: MaintenanceRequestId) => ({ commandId: maintenanceCommandIdOf(requestId) });

const retry = (attempt: AccountWriteOutcome.AccountWriteAttempt, requestId: MaintenanceRequestId) =>
  ResolveAccountResolution.make({ userId: sam.id, action: "retry", attempt, requestId });

const abandon = (attempt: AccountWriteOutcome.AccountWriteAttempt, requestId: MaintenanceRequestId) =>
  ResolveAccountResolution.make({ userId: sam.id, action: "abandon", attempt, requestId });

const recording = Story.provide(AccountResolutionAuthority, "record");

const submitted = [
  ProfileSaved.make({ profile }),
  TermsAccepted.make({ at: termsAt }),
  OnboardingSubmitted.make({ at: submittedAt }),
];

const requiredFirst = AccountResolutionRequired.make({
  at: requiredAt,
  attempt: AccountWriteOutcome.firstAttempt,
  reason: "missing-user",
});

const finishing = Story.given(sam, ...submitted);

const resolutionRequired = Story.given(sam, ...submitted, requiredFirst);

const openedCase = AccountCase.AccountCase.make({
  openedAt: requiredAt,
  openedSeq: AccountCase.AccountCaseSeq.make(4),
});

const finishingWith = (accountWrite: AccountWriteOutcome.AccountWriteOutcome) =>
  ClientOnboardingState.cases.Finishing.make({
    reminders: "active",
    profile,
    termsAcceptedAt: termsAt,
    submittedAt,
    accountWrite,
    case: openedCase,
  });

const stillRequired = Story.state(sam, (state) =>
  expect(state).toEqual(
    finishingWith(
      AccountWriteOutcome.AccountWriteOutcome.cases.ResolutionRequired.make({
        attempt: AccountWriteOutcome.firstAttempt,
        reason: "missing-user",
        at: requiredAt,
      }),
    ),
  ),
);

const retriedDecision = {
  decision: MaintenanceDecision.cases.Retried.make({ requestId: request, decidedAt, nextAttempt: secondAttempt }),
};

const accountUpdateLandsAt = (at: DateTime.Utc) => [
  Story.call(AccountStatus.markOnboarded, { userId: UserId.make("u-sam") }),
  Story.succeed(AccountStatus.markOnboarded, undefined),
  Story.then(sam, OnboardingCompleted.make({ at })),
];

const accountUpdateLands = accountUpdateLandsAt(decidedAt);

describe("ResolveAccountResolution on the attempt that requires resolution", () => {
  it.effect("retries as the next attempt, replies the decision, and the account write completes the workflow", () =>
    story(
      resolutionRequired,
      recording,
      Story.clock("2026-10-28T09:00:00Z"),
      Story.when(retry(AccountWriteOutcome.firstAttempt, request), sentAs(request)),
      Story.then(sam, AccountWriteRetried.make({ at: decidedAt, attempt: secondAttempt, requestId: request })),
      Story.replied({
        decision: MaintenanceDecision.cases.Retried.make({
          requestId: request,
          decidedAt,
          nextAttempt: secondAttempt,
        }),
      }),
      Story.state(sam, (state) =>
        expect(state).toEqual(
          finishingWith(AccountWriteOutcome.AccountWriteOutcome.cases.Pending.make({ attempt: secondAttempt })),
        ),
      ),
      ...accountUpdateLands,
    ),
  );

  it.effect("abandons the attempt, replies the decision, and writes no account", () =>
    story(
      resolutionRequired,
      recording,
      Story.clock("2026-10-28T09:00:00Z"),
      Story.when(abandon(AccountWriteOutcome.firstAttempt, request), sentAs(request)),
      Story.then(
        sam,
        AccountWriteAbandoned.make({ at: decidedAt, attempt: AccountWriteOutcome.firstAttempt, requestId: request }),
      ),
      Story.replied({
        decision: MaintenanceDecision.cases.Abandoned.make({
          requestId: request,
          decidedAt,
          attempt: AccountWriteOutcome.firstAttempt,
        }),
      }),
      Story.state(sam, (state) =>
        expect(state).toEqual(
          finishingWith(
            AccountWriteOutcome.AccountWriteOutcome.cases.Abandoned.make({
              attempt: AccountWriteOutcome.firstAttempt,
              reason: "missing-user",
              at: decidedAt,
            }),
          ),
        ),
      ),
    ),
  );
});

describe("ResolveAccountResolution under one request id", () => {
  it.effect("answers a resend of the same request with the first decision, and records nothing", () =>
    story(
      resolutionRequired,
      recording,
      Story.clock("2026-10-28T09:00:00Z"),
      Story.when(retry(AccountWriteOutcome.firstAttempt, request), sentAs(request)),
      Story.then(sam, AccountWriteRetried.make({ at: decidedAt, attempt: secondAttempt, requestId: request })),
      Story.replied(retriedDecision),
      Story.clock("2026-10-28T09:01:00Z"),
      Story.when(retry(AccountWriteOutcome.firstAttempt, request), sentAs(request)),
      Story.then(sam),
      Story.replied(retriedDecision),
      ...accountUpdateLandsAt(DateTime.makeUnsafe("2026-10-28T09:01:00Z")),
    ),
  );

  it.effect("refuses a second request id for an attempt another request already resolved", () =>
    story(
      resolutionRequired,
      recording,
      Story.clock("2026-10-28T09:00:00Z"),
      Story.when(retry(AccountWriteOutcome.firstAttempt, request), sentAs(request)),
      Story.then(sam, AccountWriteRetried.make({ at: decidedAt, attempt: secondAttempt, requestId: request })),
      Story.when(retry(AccountWriteOutcome.firstAttempt, otherRequest), sentAs(otherRequest)),
      Story.rejected(MaintenanceNotApplicable.make({})),
      Story.when(abandon(AccountWriteOutcome.firstAttempt, otherRequest), sentAs(otherRequest)),
      Story.rejected(MaintenanceNotApplicable.make({})),
      Story.then(sam),
      ...accountUpdateLands,
    ),
  );
});

describe("ResolveAccountResolution refusals", () => {
  it.effect("refuses a target whose onboarding never started, and records nothing", () =>
    story(
      recording,
      Story.when(retry(AccountWriteOutcome.firstAttempt, request), sentAs(request)),
      Story.rejected(MaintenanceTargetMissing.make({})),
      Story.then(sam),
      Story.state(sam, (state) =>
        expect(state).toEqual(ClientOnboardingState.cases.NotStarted.make({ reminders: "active" })),
      ),
    ),
  );

  it.effect("refuses every state whose account write is not the request's attempt awaiting resolution", () =>
    story(
      recording,
      Story.given(sam, ProfileSaved.make({ profile })),
      Story.when(retry(AccountWriteOutcome.firstAttempt, request), sentAs(request)),
      Story.rejected(MaintenanceNotApplicable.make({})),
      Story.given(sam, TermsAccepted.make({ at: termsAt }), OnboardingSubmitted.make({ at: submittedAt })),
      Story.when(retry(AccountWriteOutcome.firstAttempt, request), sentAs(request)),
      Story.rejected(MaintenanceNotApplicable.make({})),
      Story.when(abandon(AccountWriteOutcome.firstAttempt, request), sentAs(request)),
      Story.rejected(MaintenanceNotApplicable.make({})),
      Story.given(sam, requiredFirst),
      Story.when(retry(secondAttempt, request), sentAs(request)),
      Story.rejected(MaintenanceNotApplicable.make({})),
      Story.given(
        sam,
        AccountWriteAbandoned.make({
          at: decidedAt,
          attempt: AccountWriteOutcome.firstAttempt,
          requestId: otherRequest,
        }),
      ),
      Story.when(retry(AccountWriteOutcome.firstAttempt, request), sentAs(request)),
      Story.rejected(MaintenanceNotApplicable.make({})),
      Story.given(sam, OnboardingCompleted.make({ at: decidedAt })),
      Story.when(retry(AccountWriteOutcome.firstAttempt, request), sentAs(request)),
      Story.rejected(MaintenanceNotApplicable.make({})),
      Story.then(sam),
    ),
  );

  it.effect("reserves no request id: refused while the attempt is pending, accepted once it requires resolution", () =>
    story(
      finishing,
      recording,
      Story.clock("2026-10-27T10:00:05Z"),
      Story.when(retry(AccountWriteOutcome.firstAttempt, request), sentAs(request)),
      Story.rejected(MaintenanceNotApplicable.make({})),
      Story.then(sam),
      Story.when(
        RequireAccountResolution.make({
          userId: sam.id,
          attempt: AccountWriteOutcome.firstAttempt,
          reason: "missing-user",
        }),
      ),
      Story.then(sam, requiredFirst),
      Story.clock("2026-10-28T09:00:00Z"),
      Story.when(retry(AccountWriteOutcome.firstAttempt, request), sentAs(request)),
      Story.then(sam, AccountWriteRetried.make({ at: decidedAt, attempt: secondAttempt, requestId: request })),
      Story.replied(retriedDecision),
      ...accountUpdateLands,
    ),
  );

  it.effect("refuses a sender without record authority, records nothing, and reserves no request id", () =>
    story(
      resolutionRequired,
      Story.clock("2026-10-28T09:00:00Z"),
      Story.provide(AccountResolutionAuthority, "retry"),
      Story.when(abandon(AccountWriteOutcome.firstAttempt, request), sentAs(request)),
      Story.rejected(AccountResolutionDisabled.make({})),
      Story.then(sam),
      stillRequired,
      recording,
      Story.when(retry(AccountWriteOutcome.firstAttempt, request), sentAs(request)),
      Story.then(sam, AccountWriteRetried.make({ at: decidedAt, attempt: secondAttempt, requestId: request })),
      Story.replied(retriedDecision),
      ...accountUpdateLands,
    ),
  );
});

const asSam = Effect.provideService(CurrentActor, {
  userId: "u-sam",
  role: "client",
  status: "created",
} satisfies Actor);

const asRecorder = Effect.provideService(AccountResolutionAuthority, "record");

const refusesTheFirstWrite = (writes: Ref.Ref<ReadonlyArray<UserId>>) =>
  AccountStatus.toLayer(
    Effect.succeed({
      markOnboarded: (args) =>
        Ref.modify(writes, (earlier) => [earlier.length, [...earlier, args.userId]] as const).pipe(
          Effect.flatMap((earlier) =>
            earlier === 0 ? AccountNotWritable.make({ reason: "missing-user" }) : Effect.void,
          ),
        ),
      deleteAuthUser: () => Effect.die("no account is deleted"),
    }),
  );

const hostedOn = (platform: ReturnType<typeof InMemory.make>, accountStatus: ReturnType<typeof refusesTheFirstWrite>) =>
  Onboarding.layer(
    onboardingHandlers("record", AccountCase.accountCaseTimings).pipe(
      Layer.provide([
        accountStatus,
        ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void })),
        erasesEveryCase,
        AccountCaseAlert.toLayer(Effect.succeed({ raise: () => Effect.void })),
        ReminderOffsets.layer,
      ]),
    ),
  ).pipe(Layer.provide(platform.layer));

const accountWriteOf = (state: ClientOnboardingState) =>
  ClientOnboardingState.guards.Finishing(state) ? state.accountWrite._tag : state._tag;

describe("ResolveAccountResolution receipts, hosted in memory", () => {
  it.effect("a resend after Completed keeps the first receipt, with no second transition or write", () =>
    Effect.gen(function* () {
      const platform = InMemory.make({ manual: true });
      const writes = yield* Ref.make<ReadonlyArray<UserId>>([]);
      const hosted = yield* Layer.build(hostedOn(platform, refusesTheFirstWrite(writes)));
      const onboardings = Context.get(hosted, ClientOnboarding);
      const target = UserId.make("u-sam");

      const settled = Effect.gen(function* () {
        const failures = yield* settle(platform.control);
        const state = yield* onboardings.get(target);

        return { state: accountWriteOf(state), failures };
      });

      yield* onboardings.send(SaveProfile.make({ userId: sam.id, profile })).pipe(asSam);
      yield* onboardings.send(AcceptTerms.make({ userId: sam.id })).pipe(asSam);
      yield* onboardings.send(Submit.make({ userId: sam.id })).pipe(asSam);
      const required = yield* settled;

      const lost = yield* onboardings
        .send(retry(AccountWriteOutcome.firstAttempt, request), sentAs(request))
        .pipe(asRecorder);

      const completed = yield* settled;

      const resent = yield* onboardings
        .send(retry(AccountWriteOutcome.firstAttempt, request), sentAs(request))
        .pipe(asRecorder);

      const final = yield* settled;
      const written = yield* Ref.get(writes);

      const transition = yield* Effect.succeed(lost.events[0]).pipe(
        Effect.filterOrElse(Schema.is(AccountWriteRetried), () => Effect.die("the first send recorded no retry")),
      );

      const firstReceipt = {
        stream: "ClientOnboarding/u-sam",
        version: 5,
        commits: [{ stream: "ClientOnboarding/u-sam", version: 5 }],
        events: [AccountWriteRetried.make({ at: transition.at, attempt: secondAttempt, requestId: request })],
        reply: {
          decision: MaintenanceDecision.cases.Retried.make({
            requestId: request,
            decidedAt: transition.at,
            nextAttempt: secondAttempt,
          }),
        },
      };

      expect({ required, completed, lost, resent, final, written }).toStrictEqual({
        required: { state: "ResolutionRequired", failures: [] },
        completed: { state: "Completed", failures: [] },
        lost: firstReceipt,
        resent: firstReceipt,
        final: { state: "Completed", failures: [] },
        written: ["u-sam", "u-sam"],
      });
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a resend under the request id with another action or attempt, recording nothing", () =>
    Effect.gen(function* () {
      const platform = InMemory.make({ manual: true });
      const writes = yield* Ref.make<ReadonlyArray<UserId>>([]);
      const hosted = yield* Layer.build(hostedOn(platform, refusesTheFirstWrite(writes)));
      const onboardings = Context.get(hosted, ClientOnboarding);

      yield* onboardings.send(SaveProfile.make({ userId: sam.id, profile })).pipe(asSam);
      yield* onboardings.send(AcceptTerms.make({ userId: sam.id })).pipe(asSam);
      yield* onboardings.send(Submit.make({ userId: sam.id })).pipe(asSam);
      yield* settle(platform.control);

      const first = yield* onboardings
        .send(retry(AccountWriteOutcome.firstAttempt, request), sentAs(request))
        .pipe(asRecorder);

      const otherAction = yield* onboardings
        .send(abandon(AccountWriteOutcome.firstAttempt, request), sentAs(request))
        .pipe(asRecorder, Effect.flip);

      const otherAttempt = yield* onboardings
        .send(retry(secondAttempt, request), sentAs(request))
        .pipe(asRecorder, Effect.flip);

      const failures = yield* settle(platform.control);
      const state = yield* onboardings.get(sam.id);

      expect({ first: first.version, otherAction, otherAttempt, state: accountWriteOf(state), failures }).toStrictEqual(
        {
          first: 5,
          otherAction: Domain.CommandIdReused.make({ commandId: maintenanceCommandIdOf(request) }),
          otherAttempt: Domain.CommandIdReused.make({ commandId: maintenanceCommandIdOf(request) }),
          state: "Completed",
          failures: [],
        },
      );
    }).pipe(Effect.scoped),
  );
});
