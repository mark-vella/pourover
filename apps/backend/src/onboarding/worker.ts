import * as Alchemy from "alchemy";
import type * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";

import * as Cloudflare from "@alchemy.run/cloudflare";

import type { Mailer } from "@pourover/mail";
import { ReminderOffsets } from "@pourover/onboarding/Client/ReminderOffsets";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";

import { ActorLookup } from "../auth/ActorLookup.ts";
import { compatibility } from "../compatibility.ts";
import { MailerCloudflare } from "../mail/MailerCloudflare.ts";
import { RedactedQueryNames } from "../RedactedQueryNames.ts";
import { AccountCaseAlertLive } from "./AccountCaseAlert.ts";
import { accountStatusLive, readAccountResolution } from "./AccountStatus.ts";
import { OnboardingWorker } from "./binding.ts";
import { HostedCaseReapply, HostedCaseStore } from "./CaseStore.ts";
import { CaseTimings } from "./CaseTimings.ts";
import { composeOnboarding } from "./composeOnboarding.ts";
import { AuthUserDirectory } from "./maintenance/AuthUserDirectory.ts";
import { clientMaintenanceReceiver, isMaintenancePath } from "./maintenance/clientMaintenanceReceiver.ts";
import { MaintenanceAdmission, readClientMaintenanceCapability } from "./maintenance/MaintenanceAdmission.ts";
import { onboardingPlatform } from "./onboardingPlatform.ts";
import { OnboardingTelemetry } from "./OnboardingTelemetry.ts";
import { ReminderMailLive } from "./ReminderMail.ts";
import { withRequestBounds } from "./RequestBounds.ts";

const onboardingLive = <RMailer, ROffsets, RTimings>(layers: {
  readonly mailer: Layer.Layer<Mailer, Config.ConfigError, RMailer>;
  readonly offsets: Layer.Layer<ReminderOffsets, Config.ConfigError, ROffsets>;
  readonly timings: Layer.Layer<CaseTimings, Config.ConfigError, RTimings>;
}) =>
  Effect.gen(function* () {
    const accountResolution = yield* readAccountResolution;
    const capability = yield* readClientMaintenanceCapability;
    const caseTimings = yield* CaseTimings;

    const accountStatus = accountStatusLive(accountResolution);

    const adapters = Layer.mergeAll(
      ActorLookup.layer,
      accountStatus,
      ReminderMailLive.pipe(Layer.provide(layers.mailer)),
      layers.offsets,
      HostedCaseStore,
      AccountCaseAlertLive,
    );

    return Layer.mergeAll(
      HostedCaseReapply.pipe(
        Layer.provideMerge(composeOnboarding(accountResolution, caseTimings)),
        Layer.provide(adapters),
      ),
      MaintenanceAdmission.layer(capability, accountResolution),
      AuthUserDirectory.layer,
    );
  }).pipe(Layer.unwrap, Layer.provideMerge(layers.timings), Layer.provide(onboardingPlatform));

/** Builds the Onboarding Worker from its entrypoint and configurable mailer, reminder-offset, and case-timing layers. */
export const composeOnboardingWorker = <RMailer, ROffsets, RTimings>(
  main: string,
  mailer: Layer.Layer<Mailer, Config.ConfigError, RMailer>,
  offsets: Layer.Layer<ReminderOffsets, Config.ConfigError, ROffsets>,
  timings: Layer.Layer<CaseTimings, Config.ConfigError, RTimings>,
) =>
  OnboardingWorker.make(
    {
      main,
      compatibility,
      workersDev: false,
      observability: {
        enabled: true,
        logs: { enabled: true, invocationLogs: true },
        traces: { enabled: true },
        redactQueryString: true,
      },
    },
    Effect.gen(function* () {
      const api = yield* ClientOnboardingApi;
      const receiver = yield* clientMaintenanceReceiver;
      const client = withRequestBounds(api.fetch);

      const fetch = Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;

        if (isMaintenancePath(request.url)) {
          return yield* receiver.fetch;
        }

        return yield* client;
      });

      return { fetch };
    }).pipe(
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the Worker implementation is this runtime's entry point and hosts the Domain model it provides.
      Effect.provide(
        Layer.mergeAll(onboardingLive({ mailer, offsets, timings }), OnboardingTelemetry, RedactedQueryNames).pipe(
          Layer.provideMerge(Alchemy.RuntimeContext.phantom),
        ),
      ),
    ),
  );

/** Onboarding Worker entry that sends reminder mail through Cloudflare Email and uses default offsets and timings. */
export const SendingOnboardingWorker = composeOnboardingWorker(
  import.meta.url,
  MailerCloudflare.pipe(Layer.provide(Cloudflare.Email.SendBinding)),
  ReminderOffsets.layer,
  CaseTimings.layer,
);

// @public -- Alchemy's generated Worker entry imports this module's default export.
export default SendingOnboardingWorker;
