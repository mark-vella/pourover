import * as Option from "effect/Option";

import {
  ApplicationRoute,
  type LoggedInRoute,
  LoggedOutRoute,
  carriesStopReminders,
  linkExpired,
  resetTokenOf,
  signedInRoute,
  stopRemindersSearch,
} from "./routes.ts";

/** The route a shell shows for an address, and the address it replaces that one with, if any. */
export type Landing<Route> = Readonly<{
  route: Route;
  redirect: Option.Option<ApplicationRoute>;
}>;

export const signedInLanding = (route: ApplicationRoute): Landing<LoggedInRoute> => {
  const shown = signedInRoute(route);

  return {
    route: shown,
    redirect: ApplicationRoute.match(route, {
      Onboarding: (onboarding) =>
        carriesStopReminders(onboarding) ? Option.some(ApplicationRoute.Onboarding()) : Option.none(),
      Account: (account) => (linkExpired(account) ? Option.some(ApplicationRoute.Account()) : Option.none()),
      Login: () => Option.some(ApplicationRoute.Onboarding()),
      // A signed-in client changes the password on the account page; a reset would end this session too.
      ResetPassword: () => Option.some(ApplicationRoute.Account()),
      Home: () => Option.some(ApplicationRoute.Onboarding()),
      NotFound: () => Option.none(),
    }),
  };
};

const atLogin = (stopReminders: boolean): Landing<LoggedOutRoute> => {
  const login = LoggedOutRoute.Login({ search: stopRemindersSearch(stopReminders) });

  return { route: login, redirect: Option.some(login) };
};

export const signedOutLanding = (route: ApplicationRoute): Landing<LoggedOutRoute> =>
  ApplicationRoute.match(route, {
    Onboarding: (onboarding) => atLogin(carriesStopReminders(onboarding)),
    Account: () => atLogin(false),
    Login: (login) => ({ route: login, redirect: Option.none() }),
    // The route keeps the token; the address loses it before the page sends anything with it.
    ResetPassword: (reset) => ({
      route: reset,
      redirect: Option.isSome(resetTokenOf(reset)) ? Option.some(ApplicationRoute.ResetPassword()) : Option.none(),
    }),
    Home: (home) => ({ route: home, redirect: Option.none() }),
    NotFound: (notFound) => ({ route: notFound, redirect: Option.none() }),
  });
