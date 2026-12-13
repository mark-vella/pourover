import * as Array from "effect/Array";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import type * as Types from "effect/Types";

import * as Route from "@effect/ui/Route";

import { ResetToken } from "./domain/ResetToken.ts";

/**
 * Every search field is optional and an array of raw strings, so the Router keeps every address as written: a narrower
 * Schema would drop a value it cannot decode, or a repeated key, and replace the address without it. The helpers below
 * read the last value, as the routes before Effect UI did.
 */
const StopRemindersSearch = { "stop-reminders": Schema.String.pipe(Schema.Array, Schema.optional) };

export const ApplicationRoute = Route.union({
  Home: Route.make("/"),
  Login: Route.make("/login", { search: StopRemindersSearch }),
  Onboarding: Route.make("/onboarding", { search: StopRemindersSearch }),
  // Better Auth's magic-link verify redirects an expired or used link to its callback with `?error=INVALID_TOKEN`.
  Account: Route.make("/account", { search: { error: Schema.String.pipe(Schema.Array, Schema.optional) } }),
  // The mailed reset link, `/reset-password?token=…`. The token stays redacted in every route value.
  ResetPassword: Route.make("/reset-password", { search: { token: ResetToken.pipe(Schema.Array, Schema.optional) } }),
  NotFound: Route.make("/*"),
});

export type ApplicationRoute = typeof ApplicationRoute.Type;

export const LoggedOutRoute = ApplicationRoute.subset(["Home", "Login", "ResetPassword", "NotFound"]);

export type LoggedOutRoute = typeof LoggedOutRoute.Type;

export const LoggedInRoute = ApplicationRoute.subset(["Onboarding", "Account", "NotFound"]);

export type LoggedInRoute = typeof LoggedInRoute.Type;

/**
 * The route a signed-in page holds at an address. A logged-out address sends a signed-in visitor on, as the landing
 * does: home and the login page to onboarding, keeping the reminder mail's stop, and a reset link to the account page.
 */
export const signedInRoute = (route: ApplicationRoute): LoggedInRoute =>
  ApplicationRoute.match(route, {
    Home: () => LoggedInRoute.Onboarding(),
    Login: ({ search }) => LoggedInRoute.Onboarding({ search }),
    Onboarding: (onboarding) => onboarding,
    Account: (account) => account,
    ResetPassword: () => LoggedInRoute.Account(),
    NotFound: (notFound) => notFound,
  });

/** The routes the login page shows: the sign-in form and the reset link's page. */
export const LoginPageRoute = ApplicationRoute.subset(["Login", "ResetPassword"]);

export type LoginPageRoute = typeof LoginPageRoute.Type;

const lastOf = <A>(values: ReadonlyArray<A> | undefined): Option.Option<A> =>
  Function.pipe(Option.fromNullishOr(values), Option.flatMap(Array.last));

/** The search of a login or onboarding address that asks to stop reminders, as the reminder mail's link does. */
export const stopRemindersSearch = (stopReminders: boolean): { readonly "stop-reminders"?: ReadonlyArray<string> } =>
  stopReminders ? { "stop-reminders": [""] } : {};

/** Whether the address carries the reminder mail's stop, with or without a value. */
export const carriesStopReminders = (route: ApplicationRoute): boolean =>
  (ApplicationRoute.guards.Login(route) || ApplicationRoute.guards.Onboarding(route)) &&
  Option.isSome(lastOf(route.search["stop-reminders"]));

/** Whether Better Auth sent an expired or used sign-in link back to the account page. */
export const linkExpired = (route: ApplicationRoute): boolean =>
  ApplicationRoute.guards.Account(route) && Option.contains(lastOf(route.search.error), "INVALID_TOKEN");

/** The token a reset link carries. An empty `token` is no token, so that address opens the request form. */
export const resetTokenOf = (route: ApplicationRoute): Option.Option<ResetToken> =>
  ApplicationRoute.guards.ResetPassword(route)
    ? Function.pipe(
        lastOf(route.search.token),
        Option.filter((token) => token.pipe(Redacted.value, String.isNonEmpty)),
      )
    : Option.none();

const PATH_AND_REST = /^([^?#]*)(.*)$/su;

const decodes = Option.liftThrowable(decodeURIComponent);

const readableSegment = (segment: string): string =>
  Option.isSome(decodes(segment)) ? segment : String.replaceAll("%", "%25")(segment);

/**
 * The address with every path segment the routes cannot decode escaped as it is written, so `/%zz` reads as the
 * not-found page for `/%zz`. The Router dies on an address whose path does not decode, and its message names the
 * whole address, search included. The search is left as it is: one that does not decode reads as the not-found page.
 */
export const readableHref = (href: string): string => {
  const [, path = "", rest = ""] = PATH_AND_REST.exec(href) ?? [];

  return `${Array.join(Array.map(String.split(path, "/"), readableSegment), "/")}${rest}`;
};

/** The path a not-found address names, with its leading slash, for the page's copy. */
export const notFoundPath = (route: Types.ExtractTag<ApplicationRoute, "NotFound">): string => `/${route.params["*"]}`;
