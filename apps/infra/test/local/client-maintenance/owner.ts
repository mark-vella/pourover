import * as Cloudflare from "@alchemy.run/cloudflare";

import { compatibility } from "@pourover/backend/compatibility";
import { OnboardingEventTracer } from "@pourover/backend/onboarding/OnboardingTelemetry";

import { probe } from "./telemetry.ts";

export default class OwnerTelemetryProbe extends Cloudflare.Worker<OwnerTelemetryProbe>()(
  "OnboardingTelemetryOwner",
  { main: import.meta.url, compatibility },
  probe(OnboardingEventTracer),
) {}
