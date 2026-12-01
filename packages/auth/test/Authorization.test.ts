import * as Effect from "effect/Effect";

import { expect, it } from "@effect/vitest";

import { requirePartnerAdmin, requireSuperadmin } from "../src/Authorization.ts";
import { Forbidden } from "../src/Forbidden.ts";
import { Actor } from "../src/Identity.ts";
import { PartnerMembership } from "../src/roles/PartnerRole.ts";

const client = Actor.make({ userId: "user-1", role: "client", status: "created" });

const superadmin = Actor.make({ userId: "owner", role: "superadmin", status: "created" });

const membership = PartnerMembership.make({
  userId: client.userId,
  partnerId: "partner-1",
  role: "partner-admin",
});

const expectForbidden = Effect.fnUntraced(function* (effect: Effect.Effect<void, Forbidden>) {
  const error = yield* Effect.flip(effect);
  expect(error).toBeInstanceOf(Forbidden);
});

it.effect("allows the project owner to perform superadmin operations", () => requireSuperadmin(superadmin));

it.effect("denies ordinary clients superadmin operations", () => expectForbidden(requireSuperadmin(client)));

it.effect("allows an administrator of the requested partner", () =>
  requirePartnerAdmin(client, membership.partnerId, membership),
);

it.effect("denies access without a partner membership", () =>
  expectForbidden(requirePartnerAdmin(client, membership.partnerId, undefined)),
);

it.effect("denies an administrator access to a different partner", () =>
  expectForbidden(requirePartnerAdmin(client, "partner-2", membership)),
);

it.effect("denies access using another user's membership", () =>
  expectForbidden(
    requirePartnerAdmin(client, membership.partnerId, PartnerMembership.make({ ...membership, userId: "user-2" })),
  ),
);

it.effect("denies employees partner administrator operations", () =>
  expectForbidden(
    requirePartnerAdmin(
      client,
      membership.partnerId,
      PartnerMembership.make({ ...membership, role: "partner-employee" }),
    ),
  ),
);

it.effect("does not bypass partner membership checks for superadmins", () =>
  expectForbidden(requirePartnerAdmin(superadmin, membership.partnerId, undefined)),
);
