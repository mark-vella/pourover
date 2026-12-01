import * as Option from "effect/Option";

import type { ResetToken } from "../../domain/ResetToken.ts";
import { ApplicationRoute, type LoggedOutRoute, carriesStopReminders } from "../../route.ts";
import { LoggedOutComposition } from "./composition.ts";
import type { Notice } from "./model.ts";

/** The token a reset link carries, or none on any other route and on the page once the address is cleared. */
export const resetTokenOf = (route: typeof LoggedOutRoute.Type): Option.Option<ResetToken> =>
  ApplicationRoute.guards.ResetPassword(route) ? route.token : Option.none();

export const init = LoggedOutComposition.makeInit(
  (route: typeof LoggedOutRoute.Type, maybeNotice: Option.Option<Notice>) => ({
    childInitContext: {
      stopReminders: carriesStopReminders(route),
      showsResetPage: ApplicationRoute.guards.ResetPassword(route),
      resetToken: resetTokenOf(route),
    },
    // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- makeInit takes only the parent-owned fields; the Composition adds the bound child field, so the full Model constructor cannot build this value.
    model: { _tag: "LoggedOut", route, maybeNotice },
  }),
);
