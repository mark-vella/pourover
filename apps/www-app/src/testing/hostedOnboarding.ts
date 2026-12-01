import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type * as InMemory from "@alchemy.run/domain/InMemory";

import type { Actor } from "@pourover/auth/Identity";
import { AccountStatus } from "@pourover/onboarding/AccountStatus.external";
import { accountCaseTimings } from "@pourover/onboarding/Client/AccountCase";
import { AccountCaseAlert } from "@pourover/onboarding/Client/AccountCaseAlert.external";
import { CaseErasureResult, CaseStore } from "@pourover/onboarding/Client/CaseStore.external";
import { ReminderMail } from "@pourover/onboarding/Client/ReminderMail.external";
import { ReminderOffsets } from "@pourover/onboarding/Client/ReminderOffsets";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { CurrentActor } from "@pourover/onboarding/CurrentActor.context";
import { Onboarding, onboardingHandlers } from "@pourover/onboarding/Onboarding.model";
import { Session, Unauthorized } from "@pourover/onboarding/Session.middleware";
import { UserId } from "@pourover/onboarding/UserId";

export const sam = UserId.make("u-sam");

export const signedInAt = Date.parse("2026-11-12T09:00:00Z");

export const samActor: Actor = {
  userId: sam,
  role: "client",
  status: "created",
  sessionStartedAt: DateTime.makeUnsafe(signedInAt),
};

export const signedInAsSam = Layer.succeed(
  Session,
  Session.of((effect) => Effect.provideService(effect, CurrentActor, samActor)),
);

export const signedOut = Layer.succeed(
  Session,
  Session.of(() => Effect.fail(Unauthorized.make({}))),
);

const erased = () =>
  Effect.succeed(
    CaseErasureResult.cases.Erased.make({ counts: { events: 0, receipts: 0, outbox: 0, scheduled: 0, inbox: 0 } }),
  );

const adapters = Layer.mergeAll(
  ReminderOffsets.layer,
  ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void })),
  AccountStatus.toLayer(Effect.succeed({ markOnboarded: () => Effect.void, deleteAuthUser: () => Effect.void })),
  CaseStore.toLayer(Effect.succeed({ erase: erased, eraseDeletion: erased, eraseChurn: erased })),
  AccountCaseAlert.toLayer(Effect.succeed({ raise: () => Effect.void })),
);

export const clientOnInMemory = (session: Layer.Layer<Session>, platform: ReturnType<typeof InMemory.make>) =>
  ClientOnboardingApi.layerClientInProcess.pipe(
    Layer.provide(
      Onboarding.layer(onboardingHandlers("retry", accountCaseTimings).pipe(Layer.provide(adapters))).pipe(
        Layer.provideMerge(session),
        Layer.provide(platform.layer),
      ),
    ),
  );

export const settle = (control: InMemory.Control) =>
  control.drain.pipe(
    Effect.andThen(Effect.yieldNow),
    Effect.andThen(control.idle),
    Effect.repeat({ until: (idle) => idle, times: 200 }),
  );
