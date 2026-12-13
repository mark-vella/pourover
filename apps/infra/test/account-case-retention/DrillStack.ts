import * as Alchemy from "alchemy";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { OnboardingWorker } from "@pourover/backend/onboarding/binding";
import { MaintenanceCredentialId } from "@pourover/backend/onboarding/maintenance/MaintenanceAdmission";

import { ClientMaintenanceKey, composeClientMaintenance } from "../../src/composeClientMaintenance.ts";
import { cloudflareDomainProviders } from "../../src/providers.ts";
import RetentionDrillWorker, { DRILL_CAPABILITY } from "./worker.ts";

/** Alchemy stack name for the deployed account-case retention drill. */
export const STACK = "PvRetention";

/** Deployment stage reserved for the account-case retention drill. */
export const STAGE = "u8drill";

const credentialId = MaintenanceCredentialId.make("u8-drill");

/** Alchemy stack deploying the synthetic retention-drill Onboarding Worker and maintenance ingress. */
export const drill = Alchemy.Stack(
  STACK,
  { providers: cloudflareDomainProviders, state: Alchemy.localState() },
  Effect.gen(function* () {
    const capability = yield* Alchemy.Random("U8Capability");
    const deployedAt = yield* DateTime.now;

    const { onboarding, ingress } = yield* Effect.all(
      {
        onboarding: OnboardingWorker,
        ingress: composeClientMaintenance({ credentialId, expiresAt: DateTime.add(deployedAt, { hours: 1 }) }),
      },
      { concurrency: 1 },
    ).pipe(
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the drill stack is a deployment entry point; it builds the real maintenance ingress against the synthetic Onboarding Worker.
      Effect.provide(RetentionDrillWorker),
    );

    const key = yield* ClientMaintenanceKey;

    yield* onboarding.bind`${DRILL_CAPABILITY}`({ env: { [DRILL_CAPABILITY]: capability.text } });

    return {
      url: onboarding.url.as<string>(),
      ingress: ingress.url.as<string>(),
      capability: capability.text,
      maintenanceKey: key.text,
      onboardingScript: onboarding.workerName,
      ingressScript: ingress.workerName,
    };
  }),
);

/**
 * The blocks the drill reports from inside their own objects (`worker.ts`), sorted: the ledger's class, and each block's
 * label, `<Model>.<Block><Kind>`, which names its objects inside the model's one class (`Onboarding.Domain/…`).
 */
export const hostedClasses = [
  "CaseErasureLedger",
  "Onboarding.AccountCaseAlertsPolicy",
  "Onboarding.AccountCaseRetentionPolicy",
  "Onboarding.AccountWritePolicy",
  "Onboarding.CaseErasurePolicy",
  "Onboarding.ClientOnboardingAggregate",
  "Onboarding.ClientProgressView",
  "Onboarding.ReminderDeliveryPolicy",
  "Onboarding.RemindersPolicy",
];

/**
 * Every Durable Object class the stack declares, sorted: the ledger, the drill's own log and the model's one class,
 * which holds every object of the model, the View's runs and the directory included
 * (`@alchemy.run/domain/src/Cloudflare/Version.ts:3-12`). `test/node/retention-drill-classes.test.ts` compiles the stack
 * against this list.
 */
export const declaredClasses = ["CaseErasureLedger", "DrillLog", "Onboarding.Domain"];
