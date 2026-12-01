import * as Match from "effect/Match";
import * as Option from "effect/Option";
import { Update } from "foldkit";
import { UrlRequest } from "foldkit/navigation";
import { toString as urlToString } from "foldkit/url";

import { ApplicationBlock } from "./block.ts";
import { LoadExternal, NavigateInternal } from "./command.ts";
import { ApplicationComposition, LoggedInBinding, LoggedOutBinding } from "./composition/index.ts";
import { signedInLanding, signedOutLanding } from "./Landing.ts";
import { urlToApplicationRoute } from "./route.ts";

const { makeCommandsStep, makeNoopStep } = ApplicationBlock;

/** @internal */
export const update = ApplicationComposition.makeUpdate({
  ClickedLink: makeCommandsStep.fromMessage(({ request }) =>
    UrlRequest.match(request, {
      Internal: ({ url }) => [NavigateInternal({ url: urlToString(url) })],
      External: ({ href }) => [LoadExternal({ href })],
    }),
  ),

  ChangedUrl: (model, { url }) => {
    const route = urlToApplicationRoute(url);

    return Match.value(model).pipe(
      Match.tagsExhaustive({
        LoggedOut: () => {
          const landing = signedOutLanding(route);

          return Update.combineSteps(model, [
            LoggedOutBinding.informRouteChanged({ route: landing.route }),
            makeCommandsStep(() => Option.toArray(landing.redirect)),
          ]);
        },

        LoggedIn: () => {
          const landing = signedInLanding(route);

          return Update.combineSteps(model, [
            LoggedInBinding.informRouteChanged({ route: landing.route }),
            makeCommandsStep(() => Option.toArray(landing.redirect)),
          ]);
        },
      }),
    );
  },

  CompletedNavigateInternal: makeNoopStep(),
  CompletedLoadExternal: makeNoopStep(),
  CompletedRedirectToHome: makeNoopStep(),
  CompletedRedirectToLogin: makeNoopStep(),
  CompletedRedirectToOnboarding: makeNoopStep(),
  CompletedRedirectToAccount: makeNoopStep(),
  CompletedRedirectToResetPassword: makeNoopStep(),
});
