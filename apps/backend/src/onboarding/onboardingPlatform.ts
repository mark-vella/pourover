import * as Layer from "effect/Layer";

import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";

import { LogDomainObjectFailures } from "./OnboardingTelemetry.ts";

/**
 * The Domain platform both Onboarding entries host the model on: every object in the `eu` jurisdiction, no receipt or
 * policy delivery mark pruned (because `CaseReapply` reads the marks to raise a restored version and a resend under an
 * old command id must still find its receipt), and every Domain object call's failure logged inside its object before
 * `reportDefects` stringifies it across the RPC boundary.
 */
export const onboardingPlatform = LogDomainObjectFailures.pipe(
  Layer.provideMerge(
    DomainCloudflare.layerDurableObjects({
      jurisdiction: "eu",
      retention: { receipts: "forever", deliveries: "forever" },
    }),
  ),
);
