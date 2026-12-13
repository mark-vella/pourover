import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Backfill from "@alchemy.run/domain/Backfill";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";

import { ActorLookup } from "@pourover/backend/auth/ActorLookup";
import { AccountCaseAlertLive } from "@pourover/backend/onboarding/AccountCaseAlert";
import { accountStatusLive } from "@pourover/backend/onboarding/AccountStatus";
import { OnboardingWorker } from "@pourover/backend/onboarding/binding";
import { HostedCaseReapply, HostedCaseStore } from "@pourover/backend/onboarding/CaseStore";
import { CaseTimings } from "@pourover/backend/onboarding/CaseTimings";
import { composeOnboarding } from "@pourover/backend/onboarding/composeOnboarding";
import { CaseErasureLedger } from "@pourover/backend/onboarding/ledger/CaseErasureLedger";
import { AuthUserDirectory } from "@pourover/backend/onboarding/maintenance/AuthUserDirectory";
import {
  clientMaintenanceReceiver,
  isMaintenancePath,
} from "@pourover/backend/onboarding/maintenance/clientMaintenanceReceiver";
import {
  MaintenanceAdmission,
  readClientMaintenanceCapability,
} from "@pourover/backend/onboarding/maintenance/MaintenanceAdmission";
import { ReminderOffsetsFromConfig } from "@pourover/backend/onboarding/recording/ReminderOffsets";
import { observationsOf, observedPlatform, requestRestore } from "@pourover/backend/test/support/EmulatedRestore";
import { accountCaseTimings } from "@pourover/onboarding/Client/AccountCase";
import { CaseErasureResult, CaseStore } from "@pourover/onboarding/Client/CaseStore.external";
import { ReminderMail } from "@pourover/onboarding/Client/ReminderMail.external";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { Onboarding } from "@pourover/onboarding/Onboarding.model";
import { UserId } from "@pourover/onboarding/UserId";

const STRANDED_PREFIX = "u-del-stranded";

// workerd runs the Worker and its Durable Objects in one isolate locally (see redelivery/worker.ts), so this records
// every deletion the erase skipped.
const skipped: Record<string, number> = {};

const StrandingCaseStore = CaseStore.toLayer(
  Effect.gen(function* () {
    const caseStore = yield* CaseStore;

    return {
      ...caseStore,
      eraseDeletion: (deletion) =>
        String.startsWith(STRANDED_PREFIX)(deletion.userId)
          ? Effect.sync(() => {
              skipped[deletion.userId] = deletion.through;

              return CaseErasureResult.cases.Behind.make({ version: 0 });
            })
          : caseStore.eraseDeletion(deletion),
    };
  }),
).pipe(Layer.provide(HostedCaseStore));

/**
 * Every object whose name could hold `userId`, by route, with the class binding it lives in. Since beta.88 the model's
 * objects share one class, `Onboarding.Domain`, each named `<route>/<key>` (`@alchemy.run/domain/src/Cloudflare/Version.ts:3-12`);
 * a policy is keyed by the source stream, and a directory node is the leaf an object lists itself at before any split
 * (`Backfill.leafOf`), named here by the source whose subtree it is in. The erasure ledger keeps its own class.
 */
const objectsOf = (userId: string) => {
  const stream = `ClientOnboarding/${userId}`;
  const policies = Array.map(Onboarding.definitions.policies, ({ policyName }) => `${policyName}Policy`);

  const listed = [
    { source: "ClientOnboarding", id: userId },
    ...Array.map(Onboarding.views, ({ viewName }) => ({ source: viewName, id: userId })),
    ...Array.map(policies, (source) => ({ source, id: stream })),
  ];

  return [
    {
      binding: "Onboarding.Domain",
      route: "Onboarding.ClientOnboardingAggregate",
      name: `Onboarding.ClientOnboardingAggregate/${userId}`,
    },
    ...Array.map(Onboarding.views, ({ viewName }) => ({
      binding: "Onboarding.Domain",
      route: `Onboarding.${viewName}View`,
      name: `Onboarding.${viewName}View/${userId}`,
    })),
    ...Array.map(policies, (policy) => ({
      binding: "Onboarding.Domain",
      route: `Onboarding.${policy}`,
      name: `Onboarding.${policy}/${stream}`,
    })),
    ...Array.map(listed, (ref) => ({
      binding: "Onboarding.Domain",
      route: `Onboarding.DomainDirectory[${ref.source}]`,
      name: `Onboarding.DomainDirectory/node:${Backfill.leafOf(ref)}`,
    })),
    { binding: "CaseErasureLedger", route: "CaseErasureLedger", name: userId },
  ];
};

const SilentReminderMail = ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void }));

const accountStatus = accountStatusLive("retry");

const DeletionOnboardingLive = Layer.unwrap(
  Effect.gen(function* () {
    const capability = yield* readClientMaintenanceCapability;

    const adapters = Layer.mergeAll(
      ActorLookup.layer,
      accountStatus,
      SilentReminderMail,
      ReminderOffsetsFromConfig,
      StrandingCaseStore,
      AccountCaseAlertLive,
    );

    return Layer.mergeAll(
      HostedCaseReapply.pipe(
        Layer.provideMerge(composeOnboarding("retry", accountCaseTimings)),
        Layer.provide(adapters),
      ),
      MaintenanceAdmission.layer(capability, "retry"),
      AuthUserDirectory.layer,
      CaseErasureLedger.layer,
    );
  }),
).pipe(
  Layer.provideMerge(CaseTimings.layer),
  Layer.provide(observedPlatform({ DeleteAccount: "before-delete", ExpireWorkflow: "before-expiry" })),
  Layer.provide(DomainCloudflare.layerDurableObjects()),
);

export default OnboardingWorker.make(
  { main: import.meta.url },
  Effect.gen(function* () {
    const api = yield* ClientOnboardingApi;
    const receiver = yield* clientMaintenanceReceiver;
    const ledgers = yield* CaseErasureLedger;
    const environment = yield* Cloudflare.Workers.WorkerEnvironment;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;

        if (isMaintenancePath(request.url)) {
          return yield* receiver.fetch;
        }

        const { pathname, searchParams } = new URL(request.url, "http://localhost");
        const [, action, userId = ""] = String.split(pathname, "/");

        switch (action) {
          case "observed":
            return yield* HttpServerResponse.json(observationsOf(userId));

          case "objects": {
            // Local workerd names each object's SQLite file after its id (`.alchemy/local/<worker>-<class>/<id>.sqlite`).
            const named = yield* Effect.forEach(
              objectsOf(userId),
              ({ binding, route, name }) => {
                const namespace: unknown = environment?.[binding];

                return Predicate.hasProperty(namespace, "idFromName") && Predicate.isFunction(namespace.idFromName)
                  ? Effect.succeed({ route, file: `${globalThis.String(namespace.idFromName(name))}.sqlite` })
                  : Effect.die(new Error(`fixture: the ${binding} class is not bound`));
              },
              { concurrency: 1 },
            );

            return yield* HttpServerResponse.json(named);
          }

          case "skipped":
            return yield* HttpServerResponse.json(skipped[userId] ?? 0);

          case "restore":
            requestRestore(userId, searchParams.get("point") ?? "", "drop");

            return HttpServerResponse.empty({ status: 204 });

          case "ledger": {
            const entries = yield* ledgers.entries({ userId: UserId.make(userId) }).pipe(Effect.orDie);

            return yield* HttpServerResponse.json(
              Array.map(entries, (entry) => ({
                kind: entry._tag,
                through: entry.through,
                recordedAt: DateTime.formatIso(entry.recordedAt),
                generation: Predicate.isTagged(entry, "Churn") ? entry.generation : null,
              })),
            );
          }

          default:
            return yield* api.fetch;
        }
      }),
    };
  }).pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the fixture Worker is its own runtime entry point and hosts the real onboarding model.
    Effect.provide(DeletionOnboardingLive),
  ),
);
