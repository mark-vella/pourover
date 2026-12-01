import type { Actor } from "@pourover/auth/Identity";
import { UserId } from "@pourover/onboarding/UserId";

import { ApplicationRoute, type LoggedInRoute, carriesStopReminders } from "../../route.ts";
import { LoggedInComposition } from "./composition.ts";
import { Logout } from "./model.ts";

export const init = LoggedInComposition.makeInit((route: typeof LoggedInRoute.Type, actor: Actor) => ({
  childInitContext: {
    userId: UserId.make(actor.userId),
    stopReminders: carriesStopReminders(route),
    showsAccount: ApplicationRoute.guards.Account(route),
    linkExpired: ApplicationRoute.guards.Account(route) && route.linkExpired,
  },
  // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- makeInit takes only the parent-owned fields; the Composition adds the bound child field, so the full Model constructor cannot build this value.
  model: { _tag: "LoggedIn", route, actor, logout: Logout.Idle() },
}));
