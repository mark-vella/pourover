import * as Context from "effect/Context";
import * as Duration from "effect/Duration";

/**
 * How long one AccountWrite or CaseErasure delivery may run before it dies and is redelivered. Under the 60-second
 * lease its inbox drain holds (LEASE_MS, @alchemy.run/domain src/DurableObjects.ts:333, as patched), which a call that
 * keeps failing in transit, retried for about a minute (TRANSIT_RETRY, :246-250), would otherwise outlast.
 */
export const DeliveryDeadline = Context.Reference<Duration.Duration>("@pourover/onboarding/Client/DeliveryDeadline", {
  defaultValue: () => Duration.seconds(50),
});
