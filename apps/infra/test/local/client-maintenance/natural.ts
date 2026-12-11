import * as Function from "effect/Function";
import * as Layer from "effect/Layer";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { layer as cloudflareTracerLayer } from "@alchemy.run/cloudflare/Workers/CloudflareTracer";
import { Platform } from "@alchemy.run/domain/Platform";

import { compatibility } from "@pourover/backend/compatibility";

import * as Telemetry from "./telemetry.ts";

/** Local probe Worker running with Cloudflare's natural tracer and unwrapped console logging. */
export default class NaturalTelemetryProbe extends Cloudflare.Worker<NaturalTelemetryProbe>()(
  "OnboardingTelemetryNatural",
  { main: import.meta.url, compatibility },
  Telemetry.probe({
    tracer: cloudflareTracerLayer,
    wrapConsole: Function.identity,
    decoratePlatform: Layer.effect(Platform, Platform),
  }),
) {}
