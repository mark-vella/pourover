import * as Match from "effect/Match";
import * as Option from "effect/Option";

import { RedirectToAccount, RedirectToLogin, RedirectToOnboarding, RedirectToResetPassword } from "./command.ts";
import { ApplicationRoute, type LoggedInRoute, type LoggedOutRoute } from "./route.ts";

type SignedInLanding = Readonly<{
  route: typeof LoggedInRoute.Type;
  redirect: Option.Option<ReturnType<typeof RedirectToOnboarding> | ReturnType<typeof RedirectToAccount>>;
}>;

type SignedOutLanding = Readonly<{
  route: typeof LoggedOutRoute.Type;
  redirect: Option.Option<ReturnType<typeof RedirectToLogin> | ReturnType<typeof RedirectToResetPassword>>;
}>;

const onboardingAtPlainAddress = (stopReminders: boolean): SignedInLanding => ({
  route: ApplicationRoute.Onboarding({ stopReminders }),
  redirect: Option.some(RedirectToOnboarding()),
});

export const signedInLanding = (route: typeof ApplicationRoute.Type): SignedInLanding =>
  Match.value(route).pipe(
    Match.tagsExhaustive({
      Onboarding: (onboarding) =>
        onboarding.stopReminders ? onboardingAtPlainAddress(true) : { route: onboarding, redirect: Option.none() },
      Account: (account) =>
        account.linkExpired
          ? { route: account, redirect: Option.some(RedirectToAccount()) }
          : { route: account, redirect: Option.none() },
      Login: ({ stopReminders }) => onboardingAtPlainAddress(stopReminders),
      // A signed-in client changes the password on the account page; a reset would end this session too.
      ResetPassword: () => ({
        route: ApplicationRoute.Account({ linkExpired: false }),
        redirect: Option.some(RedirectToAccount()),
      }),
      Home: () => onboardingAtPlainAddress(false),
      NotFound: (notFound) => ({ route: notFound, redirect: Option.none() }),
    }),
  );

export const signedOutLanding = (route: typeof ApplicationRoute.Type): SignedOutLanding =>
  Match.value(route).pipe(
    Match.tagsExhaustive({
      Onboarding: ({ stopReminders }) => ({
        route: ApplicationRoute.Login({ stopReminders }),
        redirect: Option.some(RedirectToLogin({ stopReminders })),
      }),
      Account: () => ({
        route: ApplicationRoute.Login({ stopReminders: false }),
        redirect: Option.some(RedirectToLogin({ stopReminders: false })),
      }),
      Login: (login) => ({ route: login, redirect: Option.none() }),
      // The route keeps the token; the address loses it before the page sends anything with it.
      ResetPassword: (reset) => ({
        route: reset,
        redirect: Option.isSome(reset.token) ? Option.some(RedirectToResetPassword()) : Option.none(),
      }),
      Home: (home) => ({ route: home, redirect: Option.none() }),
      NotFound: (notFound) => ({ route: notFound, redirect: Option.none() }),
    }),
  );
