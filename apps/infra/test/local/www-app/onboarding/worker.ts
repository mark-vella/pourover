import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";

import { ActorLookup } from "@pourover/backend/auth/ActorLookup";
import { AccountCaseAlertLive } from "@pourover/backend/onboarding/AccountCaseAlert";
import { OnboardingWorker } from "@pourover/backend/onboarding/binding";
import { HostedCaseStore } from "@pourover/backend/onboarding/CaseStore";
import { composeOnboarding } from "@pourover/backend/onboarding/composeOnboarding";
import { AccountNotWritable, AccountStatus } from "@pourover/onboarding/AccountStatus.external";
import { accountCaseTimings } from "@pourover/onboarding/Client/AccountCase";
import { ReminderMail } from "@pourover/onboarding/Client/ReminderMail.external";
import { ReminderOffsets } from "@pourover/onboarding/Client/ReminderOffsets";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";

import { hasUnwritableAccount } from "../BrowserUsers.ts";

const markOnboarded = ({ userId }: { readonly userId: string }) =>
  hasUnwritableAccount(userId) ? Effect.fail(AccountNotWritable.make({ reason: "missing-user" })) : Effect.void;

const AccountWrites = AccountStatus.toLayer(Effect.succeed({ deleteAuthUser: () => Effect.void, markOnboarded }));

const ReminderMailSucceeds = ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void }));

const OnboardingLive = composeOnboarding("record", accountCaseTimings).pipe(
  Layer.provide(
    Layer.mergeAll(
      ActorLookup.layer,
      AccountWrites,
      ReminderMailSucceeds,
      ReminderOffsets.layer,
      HostedCaseStore,
      AccountCaseAlertLive,
    ),
  ),
  Layer.provide(DomainCloudflare.layerDurableObjects()),
);

export default OnboardingWorker.make(
  { main: import.meta.url },
  Effect.gen(function* () {
    const api = yield* ClientOnboardingApi;

    return { fetch: api.fetch };
  }).pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the stub Worker is its own runtime entry point and hosts the real onboarding model.
    Effect.provide(OnboardingLive),
  ),
);
