import * as Layer from "effect/Layer";

import * as Cloudflare from "@alchemy.run/cloudflare";

import { compatibility } from "@pourover/backend/compatibility";
import {
  LogDomainObjectFailures,
  OnboardingEventTracer,
  OnboardingLogCauses,
} from "@pourover/backend/onboarding/OnboardingTelemetry";

import * as Telemetry from "./telemetry.ts";

/** Local probe Worker running with the Onboarding event tracer, redacted log causes, and DO failure logging. */
export default class OwnerTelemetryProbe extends Cloudflare.Worker<OwnerTelemetryProbe>()(
  "OnboardingTelemetryOwner",
  { main: import.meta.url, compatibility },
  Telemetry.probe({
    tracer: OnboardingEventTracer,
    wrapConsole: (capture) => OnboardingLogCauses.pipe(Layer.provide(capture)),
    decoratePlatform: LogDomainObjectFailures,
  }),
) {}
