import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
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
import * as EmulatedRestore from "@pourover/backend/test/support/EmulatedRestore";
import { AccountNotWritable, AccountStatus } from "@pourover/onboarding/AccountStatus.external";
import * as AccountCase from "@pourover/onboarding/Client/AccountCase";
import { AccountCaseAlert } from "@pourover/onboarding/Client/AccountCaseAlert.external";
import { CaseErasureRequest } from "@pourover/onboarding/Client/CaseStore.external";
import { ReminderMail } from "@pourover/onboarding/Client/ReminderMail.external";
import { ReminderOffsets } from "@pourover/onboarding/Client/ReminderOffsets";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

/** Synthetic bearer key accepted by the local case-erasure ledger drill Worker. */
export const ledgerKey = "synthetic-ledger-drill-key-0123456789abcdefghijklmnopqrstuvwxyz";

/**
 * Retention window for ledger rows in the local drill.
 *
 * Outlives every gap between a row's record and a reapply that reads it here: under 250 ms measured on the fast path,
 * plus room for a failed delivery to retry on Domain's persistent queue alarm before the reapply.
 */
const ledgerWindow = Duration.seconds(12);

/** Short case timings so the restart case reads all three timers from the first observation while they are pending. */
const caseTimings: AccountCase.AccountCaseTimings = {
  review: Duration.seconds(3),
  finalNotice: Duration.seconds(4),
  expiry: Duration.seconds(6),
};

const ObservedPlatform = EmulatedRestore.observedPlatform({
  SaveProfile: "before-profile",
  RequireAccountResolution: "before-case",
});

const UnwritableAccountStatus = AccountStatus.toLayer(
  Effect.succeed({
    deleteAuthUser: () => Effect.die("no auth user is deleted here"),
    markOnboarded: () => AccountNotWritable.make({ reason: "missing-user" }),
  }),
);

const SilentReminderMail = ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void }));

const SilentAlert = AccountCaseAlert.toLayer(Effect.succeed({ raise: () => Effect.void }));

const ledger = CaseErasureLedger.layerWithRetention(ledgerWindow);

const erasure = Layer.mergeAll(DomainCloudflare.layerErasure, ledger);

const maybeCapability = Option.some({
  key: Redacted.make(ledgerKey),
  credentialId: MaintenanceCredentialId.make("ledger-drill"),
  expiresAt: DateTime.makeUnsafe("2030-01-01T00:00:00.000Z"),
});

const decodeThrough = Schema.decodeUnknownEffect(Schema.FiniteFromString);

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
      MaintenanceAdmission.layer(maybeCapability, "record"),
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

/** Local fixture Worker exercising the case-erasure ledger, restore emulation, and maintenance reapply endpoints. */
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
        const [, action, userId = ""] = Function.pipe(pathname, String.split("/"));

        return yield* Match.value(action).pipe(
          Match.when("observed", () => HttpServerResponse.json(EmulatedRestore.observationsOf(userId))),
          Match.when("restore", () =>
            Effect.sync(() => {
              EmulatedRestore.requestRestore(
                userId,
                searchParams.get("point") ?? "",
                searchParams.get("alarm") === "drop" ? "drop" : "keep",
              );

              return HttpServerResponse.empty({ status: 204 });
            }),
          ),
          Match.when("ledger", () =>
            ledgers.entries({ userId: UserId.make(userId) }).pipe(
              Effect.orDie,
              Effect.map(
                Array.map((entry) => ({
                  through: entry.through,
                  mode: Match.valueTags(entry, {
                    Case: (caseEntry) => caseEntry.mode,
                    Deletion: (deletion) => deletion._tag,
                    Churn: (churn) => churn._tag,
                  }),
                  recordedAt: DateTime.formatIso(entry.recordedAt),
                })),
              ),
              Effect.flatMap(HttpServerResponse.json),
            ),
          ),
          Match.when("record", () =>
            Effect.gen(function* () {
              const through = yield* decodeThrough(searchParams.get("through"));

              const erasureRequest = CaseErasureRequest.cases.Case.make({
                userId: UserId.make(userId),
                through: AccountCase.ErasedThrough.make(through),
                openedSeq: AccountCase.AccountCaseSeq.make(1),
                openedAt: DateTime.makeUnsafe("2026-10-27T10:00:05Z"),
                mode: "unresolved",
              });

              yield* ledgers.record(erasureRequest);

              return HttpServerResponse.empty({ status: 204 });
            }).pipe(Effect.orDie),
          ),
          Match.orElse(() => api.fetch),
        );
      }),
    };
  }).pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the fixture Worker is its own runtime entry point.
    Effect.provide(LedgerDrillLive),
  ),
) {}
