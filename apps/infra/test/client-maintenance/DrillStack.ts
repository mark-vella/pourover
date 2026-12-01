import * as Alchemy from "alchemy";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Cloudflare from "@alchemy.run/cloudflare";

import ApiWorker from "@pourover/backend";
import { ACCOUNT_WRITE_KEY } from "@pourover/backend/auth/AccountWriteKey";
import { AuthWorker } from "@pourover/backend/auth/binding";
import { ACCOUNT_RESOLUTION } from "@pourover/backend/onboarding/AccountStatus";
import { OnboardingWorker } from "@pourover/backend/onboarding/binding";
import { MaintenanceCredentialId } from "@pourover/backend/onboarding/maintenance/MaintenanceAdmission";
import { REMINDER_OFFSETS, reminderOffsetsBinding } from "@pourover/backend/onboarding/recording/ReminderOffsets";
import { RecordingOnboardingWorker } from "@pourover/backend/onboarding/recording/worker";

import {
  ClientMaintenanceKey,
  type ClientMaintenanceSettings,
  composeClientMaintenance,
} from "../../src/composeClientMaintenance.ts";
import { cloudflareDomainProviders } from "../../src/providers.ts";
import { reminderOffsets } from "../composeTestStack.ts";
import NoUsersAuthWorker from "../local/account-resolution/auth.ts";

export const stackName = "PvCmDrill";

export const stage = "cmdrill";

const plainText = (name: string, text: string) => ({ bindings: [{ type: "plain_text" as const, name, text }] });

type Settings =
  | { readonly maintenance: "on"; readonly writers: "record" | "retry"; readonly generation: number }
  | { readonly maintenance: "removed"; readonly generation: number };

export const recording = (generation: number): Settings => ({ maintenance: "on", writers: "record", generation });

const synthetic = {
  credentialId: MaintenanceCredentialId.make("r1t4-drill-owner"),
  expiresAt: DateTime.makeUnsafe("2030-01-01T00:00:00.000Z"),
} satisfies ClientMaintenanceSettings;

const maintenanceOf = Effect.fnUntraced(function* (settings: Settings) {
  if (settings.maintenance === "removed") {
    return null;
  }

  const ingress = yield* composeClientMaintenance(synthetic);
  const key = yield* ClientMaintenanceKey;

  return { ingress, key: key.text };
});

export const stackWith = (settings: Settings) =>
  Alchemy.Stack(
    stackName,
    { providers: cloudflareDomainProviders, state: Cloudflare.state() },
    Effect.gen(function* () {
      const { auth, onboarding, api, maintenance } = yield* Effect.all(
        {
          auth: AuthWorker,
          onboarding: OnboardingWorker,
          api: ApiWorker,
          maintenance: maintenanceOf(settings),
        },
        { concurrency: 1 },
      ).pipe(
        // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test stack is a deployment entry point; it builds the real gateway, Onboarding entry and maintenance ingress against an auth Worker that stores no user.
        Effect.provide(RecordingOnboardingWorker.pipe(Layer.provideMerge(NoUsersAuthWorker))),
      );

      const offsets = yield* reminderOffsetsBinding(reminderOffsets).pipe(Effect.orDie);
      const accountWriteKey = yield* Alchemy.Random("AccountWriteKey");

      yield* onboarding.bind`${REMINDER_OFFSETS}`({ bindings: [offsets] });
      yield* onboarding.bind`PUBLIC_APP_URL`(plainText("PUBLIC_APP_URL", "https://app.example.com"));
      yield* onboarding.bind`DRILL_GENERATION`(plainText("DRILL_GENERATION", `${settings.generation}`));
      yield* auth.bind`${ACCOUNT_WRITE_KEY}`({ env: { [ACCOUNT_WRITE_KEY]: accountWriteKey.text } });
      yield* onboarding.bind`${ACCOUNT_WRITE_KEY}`({ env: { [ACCOUNT_WRITE_KEY]: accountWriteKey.text } });

      if (settings.maintenance === "on" && settings.writers === "record") {
        yield* onboarding.bind`${ACCOUNT_RESOLUTION}`(plainText(ACCOUNT_RESOLUTION, "record"));
      }

      return {
        gateway: api.url.as<string>(),
        ingress: maintenance === null ? null : maintenance.ingress.url.as<string>(),
        maintenanceKey: maintenance === null ? null : maintenance.key,
      };
    }),
  );
