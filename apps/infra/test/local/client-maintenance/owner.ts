import * as Layer from "effect/Layer";

import * as Cloudflare from "@alchemy.run/cloudflare";

import { compatibility } from "@pourover/backend/compatibility";
import {
  LogDomainObjectFailures,
  OnboardingEventTracer,
  OnboardingLogCauses,
} from "@pourover/backend/onboarding/OnboardingTelemetry";

import { probe } from "./telemetry.ts";

export default class OwnerTelemetryProbe extends Cloudflare.Worker<OwnerTelemetryProbe>()(
  "OnboardingTelemetryOwner",
  { main: import.meta.url, compatibility },
  probe(OnboardingEventTracer, (capture) => OnboardingLogCauses.pipe(Layer.provide(capture)), LogDomainObjectFailures),
) {}
