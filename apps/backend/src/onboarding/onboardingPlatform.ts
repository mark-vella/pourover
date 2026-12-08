import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";

/**
 * The Domain platform both Onboarding entries host the model on: every object in the `eu` jurisdiction, and no
 * receipt or policy delivery mark pruned, because `CaseReapply` reads the marks to raise a restored version and a
 * resend under an old command id must still find its receipt.
 */
export const onboardingPlatform = DomainCloudflare.layerDurableObjects({
  jurisdiction: "eu",
  retention: { receipts: "forever", deliveries: "forever" },
});
