import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";

import { CaseReapply, CaseStoreFromLedger } from "@pourover/backend/onboarding/CaseStore";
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
  MaintenanceCredentialId,
} from "@pourover/backend/onboarding/maintenance/MaintenanceAdmission";
import { CookieActorLookup } from "@pourover/backend/test/support/CookieActorLookup";
import { observationsOf, observedPlatform, requestRestore } from "@pourover/backend/test/support/EmulatedRestore";
import { AccountNotWritable, AccountStatus } from "@pourover/onboarding/AccountStatus.external";
import { AccountCaseSeq, type AccountCaseTimings, ErasedThrough } from "@pourover/onboarding/Client/AccountCase";
import { AccountCaseAlert } from "@pourover/onboarding/Client/AccountCaseAlert.external";
import { CaseErasureRequest } from "@pourover/onboarding/Client/CaseStore.external";
import { ReminderMail } from "@pourover/onboarding/Client/ReminderMail.external";
import { ReminderOffsets } from "@pourover/onboarding/Client/ReminderOffsets";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

export const ledgerKey = "synthetic-ledger-drill-key-0123456789abcdefghijklmnopqrstuvwxyz";

/**
 * Outlives every gap between a row's record and a reapply that reads it here: under 250 ms measured on the fast path,
 * plus room for a failed delivery to retry on Domain's persistent queue alarm before the reapply.
 */
const ledgerWindow = Duration.seconds(12);

/** The restart case reads the second case's three timers from the first command observed while they are all pending. */
const caseTimings: AccountCaseTimings = {
  review: Duration.seconds(3),
  finalNotice: Duration.seconds(4),
  expiry: Duration.seconds(6),
};

const ObservedPlatform = observedPlatform({
  SaveProfile: "before-profile",
  RequireAccountResolution: "before-case",
});

const UnwritableAccountStatus = AccountStatus.toLayer(
  Effect.succeed({
    deleteAuthUser: () => Effect.die("no auth user is deleted here"),
    markOnboarded: () => Effect.fail(AccountNotWritable.make({ reason: "missing-user" })),
  }),
);

const SilentReminderMail = ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void }));

const SilentAlert = AccountCaseAlert.toLayer(Effect.succeed({ raise: () => Effect.void }));

const ledger = CaseErasureLedger.layerWithRetention(ledgerWindow);

const erasure = Layer.mergeAll(DomainCloudflare.layerErasure, ledger);

const capability = Option.some({
  key: Redacted.make(ledgerKey),
  credentialId: MaintenanceCredentialId.make("ledger-drill"),
  expiresAt: DateTime.makeUnsafe("2030-01-01T00:00:00.000Z"),
});

const LedgerDrillLive = Layer.mergeAll(
  CaseReapply.layer.pipe(
    Layer.provide(erasure),
    Layer.provideMerge(composeOnboarding("record", caseTimings)),
    Layer.provide(
      Layer.mergeAll(
        CookieActorLookup,
        UnwritableAccountStatus,
        SilentReminderMail,
        ReminderOffsets.layer,
        CaseStoreFromLedger.pipe(Layer.provide(erasure)),
        SilentAlert,
      ),
    ),
  ),
  ledger,
).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      MaintenanceAdmission.layer(capability, "record"),
      Layer.succeed(CaseTimings, caseTimings),
      Layer.succeed(
        AuthUserDirectory,
        AuthUserDirectory.of({ describe: () => Effect.die("this fixture describes no auth user") }),
      ),
    ),
  ),
  Layer.provide(ObservedPlatform),
  Layer.provide(DomainCloudflare.layerDurableObjects()),
);

export default class LedgerDrillWorker extends Cloudflare.Worker<LedgerDrillWorker>()(
  "OnboardingLedgerDrill",
  { main: import.meta.url },
  Effect.gen(function* () {
    const api = yield* ClientOnboardingApi;
    const receiver = yield* clientMaintenanceReceiver;
    const ledgers = yield* CaseErasureLedger;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;

        if (isMaintenancePath(request.url)) {
          return yield* receiver.fetch;
        }

        const { pathname, searchParams } = new URL(request.url, "http://localhost");
        const [, action, userId = ""] = String.split("/")(pathname);

        switch (action) {
          case "observed":
            return yield* HttpServerResponse.json(observationsOf(userId));

          case "restore":
            requestRestore(
              userId,
              searchParams.get("point") ?? "",
              searchParams.get("alarm") === "drop" ? "drop" : "keep",
            );

            return HttpServerResponse.empty({ status: 204 });

          case "ledger": {
            const entries = yield* ledgers.entries({ userId: UserId.make(userId) }).pipe(Effect.orDie);

            return yield* HttpServerResponse.json(
              Array.map(entries, (entry) => ({
                through: entry.through,
                mode: Predicate.isTagged(entry, "Case") ? entry.mode : entry._tag,
                recordedAt: DateTime.formatIso(entry.recordedAt),
              })),
            );
          }

          case "record": {
            const erasureRequest = CaseErasureRequest.cases.Case.make({
              userId: UserId.make(userId),
              through: ErasedThrough.make(Number(searchParams.get("through"))),
              openedSeq: AccountCaseSeq.make(1),
              openedAt: DateTime.makeUnsafe("2026-10-27T10:00:05Z"),
              mode: "unresolved",
            });

            yield* ledgers.record(erasureRequest).pipe(Effect.orDie);

            return HttpServerResponse.empty({ status: 204 });
          }

          default:
            return yield* api.fetch;
        }
      }),
    };
  }).pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the fixture Worker is its own runtime entry point.
    Effect.provide(LedgerDrillLive),
  ),
) {}
