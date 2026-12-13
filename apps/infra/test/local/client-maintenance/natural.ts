import * as Function from "effect/Function";
import * as Layer from "effect/Layer";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { layer as cloudflareTracerLayer } from "@alchemy.run/cloudflare/Workers/CloudflareTracer";
import { Platform } from "@alchemy.run/domain/Platform";

import { compatibility } from "@pourover/backend/compatibility";

import { probe } from "./telemetry.ts";

export default class NaturalTelemetryProbe extends Cloudflare.Worker<NaturalTelemetryProbe>()(
  "OnboardingTelemetryNatural",
  { main: import.meta.url, compatibility },
  probe(cloudflareTracerLayer, Function.identity, Layer.effect(Platform, Platform)),
) {}
