import * as Effect from "effect/Effect";

import { Forbidden } from "./Forbidden.ts";
import type { Actor } from "./Identity.ts";
import type { PartnerMembership } from "./roles/PartnerRole.ts";

export const requireSuperadmin = Effect.fnUntraced(function* (actor: Actor): Effect.gen.Return<void, Forbidden> {
  if (actor.role !== "superadmin") {
    return yield* Forbidden.make({});
  }

  return undefined;
});

// Membership must come from trusted storage, never from a client-supplied claim.
export const requirePartnerAdmin = Effect.fnUntraced(function* (
  actor: Actor,
  partnerId: string,
  membership: PartnerMembership | undefined,
): Effect.gen.Return<void, Forbidden> {
  if (membership === undefined) {
    return yield* Forbidden.make({});
  }

  if (membership.userId !== actor.userId || membership.partnerId !== partnerId) {
    return yield* Forbidden.make({});
  }

  if (membership.role !== "partner-admin") {
    return yield* Forbidden.make({});
  }

  return undefined;
});
