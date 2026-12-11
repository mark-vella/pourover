import * as Option from "effect/Option";

import * as Routes from "./routes.ts";

/** Route a shell renders for an address and any replacement address to write to the Router. */
export type Landing<Route> = Readonly<{
  route: Route;
  redirect: Option.Option<Routes.ApplicationRoute>;
}>;

/** Resolves the signed-in shell route and any URL-stripping or guard redirect for an address. */
export const signedInLanding = (route: Routes.ApplicationRoute): Landing<Routes.LoggedInRoute> => {
  const shown = Routes.signedInRoute(route);

  return {
    route: shown,
    redirect: Routes.ApplicationRoute.match(route, {
      Onboarding: (onboarding) =>
        Routes.carriesStopReminders(onboarding) ? Option.some(Routes.ApplicationRoute.Onboarding()) : Option.none(),
      Account: (account) =>
        Routes.linkExpired(account) ? Option.some(Routes.ApplicationRoute.Account()) : Option.none(),
      Login: () => Option.some(Routes.ApplicationRoute.Onboarding()),
      // A signed-in client changes the password on the account page; a reset would end this session too.
      ResetPassword: () => Option.some(Routes.ApplicationRoute.Account()),
      Home: () => Option.some(Routes.ApplicationRoute.Onboarding()),
      NotFound: () => Option.none(),
    }),
  };
};

const atLogin = (stopReminders: boolean): Landing<Routes.LoggedOutRoute> => {
  const login = Routes.LoggedOutRoute.Login({ search: Routes.stopRemindersSearch(stopReminders) });

  return { route: login, redirect: Option.some(login) };
};

/** Resolves the signed-out shell route and any login guard or token-stripping redirect for an address. */
export const signedOutLanding = (route: Routes.ApplicationRoute): Landing<Routes.LoggedOutRoute> =>
  Routes.ApplicationRoute.match(route, {
    Onboarding: (onboarding) => atLogin(Routes.carriesStopReminders(onboarding)),
    Account: () => atLogin(false),
    Login: (login) => ({ route: login, redirect: Option.none() }),
    // The route keeps the token; the address loses it before the page sends anything with it.
    ResetPassword: (reset) => ({
      route: reset,
      redirect: Option.isSome(Routes.resetTokenOf(reset))
        ? Option.some(Routes.ApplicationRoute.ResetPassword())
        : Option.none(),
    }),
    Home: (home) => ({ route: home, redirect: Option.none() }),
    NotFound: (notFound) => ({ route: notFound, redirect: Option.none() }),
  });
