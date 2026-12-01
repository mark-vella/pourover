import * as Option from "effect/Option";
import type { Url } from "foldkit/url";

import { ApplicationComposition, LoggedInBinding, LoggedOutBinding } from "./composition/index.ts";
import type { Flags } from "./flags.ts";
import { signedInLanding, signedOutLanding } from "./Landing.ts";
import { urlToApplicationRoute } from "./route.ts";

/** @internal */
export const init = ApplicationComposition.makeInit((flags: typeof Flags.Type, url: Url) => {
  const route = urlToApplicationRoute(url);

  return Option.match(flags.maybeActor, {
    onNone: () => {
      const landing = signedOutLanding(route);

      return LoggedOutBinding.init({
        args: [landing.route, Option.none()],
        toParentModel: (loggedOut) => loggedOut,
        commands: Option.toArray(landing.redirect),
      });
    },

    onSome: (actor) => {
      const landing = signedInLanding(route);

      return LoggedInBinding.init({
        args: [landing.route, actor],
        toParentModel: (loggedIn) => loggedIn,
        commands: Option.toArray(landing.redirect),
      });
    },
  });
});
