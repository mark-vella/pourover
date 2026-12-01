import * as Alchemy from "alchemy";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { OnboardingWorker } from "@pourover/backend/onboarding/binding";
import {
  CLIENT_MAINTENANCE_CREDENTIAL_ID,
  CLIENT_MAINTENANCE_EXPIRES_AT,
  CLIENT_MAINTENANCE_KEY,
  type MaintenanceCredentialId,
} from "@pourover/backend/onboarding/maintenance/MaintenanceAdmission";
import ClientMaintenanceIngress from "@pourover/backend/onboarding/maintenance/worker";

/** One stage's owner capability without its key. Both values are bound as plain text, so neither may be secret. */
export interface ClientMaintenanceSettings {
  readonly credentialId: MaintenanceCredentialId;
  readonly expiresAt: DateTime.Utc;
}

const plainText = (name: string, text: string) => ({ bindings: [{ type: "plain_text" as const, name, text }] });

export const ClientMaintenanceKey = Alchemy.Random("ClientMaintenanceKey");

export const composeClientMaintenance = Effect.fn("composeClientMaintenance")(function* ({
  credentialId,
  expiresAt,
}: ClientMaintenanceSettings) {
  const onboarding = yield* OnboardingWorker;
  const ingress = yield* ClientMaintenanceIngress;
  const key = yield* ClientMaintenanceKey;

  yield* onboarding.bind`${CLIENT_MAINTENANCE_KEY}`({ env: { [CLIENT_MAINTENANCE_KEY]: key.text } });

  yield* onboarding.bind`${CLIENT_MAINTENANCE_CREDENTIAL_ID}`(
    plainText(CLIENT_MAINTENANCE_CREDENTIAL_ID, credentialId),
  );

  yield* onboarding.bind`${CLIENT_MAINTENANCE_EXPIRES_AT}`(
    plainText(CLIENT_MAINTENANCE_EXPIRES_AT, DateTime.formatIso(expiresAt)),
  );

  return ingress;
});
