import * as Array from "effect/Array";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import type * as Types from "effect/Types";
import * as Route from "effect/ui/Route";

import { ResetToken } from "./domain/ResetToken.ts";

/**
 * Every search field is optional and an array of raw strings, so the Router keeps every address as written: a narrower
 * Schema would drop a value it cannot decode, or a repeated key, and replace the address without it. The helpers below
 * read the last value, as the routes before Effect UI did.
 */
const StopRemindersSearch = { "stop-reminders": Schema.String.pipe(Schema.Array, Schema.optional) };

/** Union of all client application routes. */
export type ApplicationRoute = typeof ApplicationRoute.Type;

/** Route union for all client application addresses, keeping raw string arrays on search fields so unrecognized values are preserved. */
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

/** Subset of application routes rendered by the signed-out shell. */
export type LoggedOutRoute = typeof LoggedOutRoute.Type;

/** Route subset for the signed-out shell. */
export const LoggedOutRoute = ApplicationRoute.subset(["Home", "Login", "ResetPassword", "NotFound"]);

/** Subset of application routes rendered by the signed-in shell. */
export type LoggedInRoute = typeof LoggedInRoute.Type;

/** Route subset for the signed-in shell. */
export const LoggedInRoute = ApplicationRoute.subset(["Onboarding", "Account", "NotFound"]);

/**
 * Maps any application route to the signed-in route its shell holds, forwarding home and login to onboarding
 * (preserving reminder-stop search) and reset-password to account.
 */
export const signedInRoute = (route: ApplicationRoute): LoggedInRoute =>
  ApplicationRoute.match(route, {
    Home: () => LoggedInRoute.Onboarding(),
    Login: (login) => LoggedInRoute.Onboarding({ search: login.search }),
    Onboarding: (onboarding) => onboarding,
    Account: (account) => account,
    ResetPassword: () => LoggedInRoute.Account(),
    NotFound: (notFound) => notFound,
  });

/** Subset of routes handled by the login page. */
export type LoginPageRoute = typeof LoginPageRoute.Type;

/** Route subset for the login page: the sign-in form and the password-reset link screen. */
export const LoginPageRoute = ApplicationRoute.subset(["Login", "ResetPassword"]);

const lastOf: <A>(values: ReadonlyArray<A> | undefined) => Option.Option<A> = Function.flow(
  Option.fromNullishOr,
  Option.flatMap(Array.last),
);

/** Builds the search object for a login or onboarding address requesting reminder opt-out. */
export const stopRemindersSearch = (
  stopReminders: boolean,
): { readonly "stop-reminders"?: ReadonlyArray<string> | undefined } =>
  stopReminders ? { "stop-reminders": [""] } : {};

/** Reports whether the route carries the reminder-mail stop query parameter, with or without a value. */
export const carriesStopReminders = (route: ApplicationRoute): boolean =>
  (ApplicationRoute.guards.Login(route) || ApplicationRoute.guards.Onboarding(route)) &&
  Option.isSome(lastOf(route.search["stop-reminders"]));

/** Reports whether Better Auth redirected an expired or used sign-in link to the account page. */
export const linkExpired = (route: ApplicationRoute): boolean =>
  ApplicationRoute.guards.Account(route) && Option.contains(lastOf(route.search.error), "INVALID_TOKEN");

/** Extracts the non-empty redacted token from a password-reset route, treating an empty `token` as absent. */
export const resetTokenOf = (route: ApplicationRoute): Option.Option<ResetToken> =>
  ApplicationRoute.guards.ResetPassword(route)
    ? Function.pipe(lastOf(route.search.token), Option.filter(Function.flow(Redacted.value, String.isNonEmpty)))
    : Option.none();

const PATH_AND_REST = /^([^?#]*)(.*)$/su;

const decodes = Option.liftThrowable(decodeURIComponent);

const readableSegment = (segment: string): string =>
  Option.isSome(decodes(segment)) ? segment : Function.pipe(segment, String.replaceAll("%", "%25"));

/**
 * Escapes undecodable path segments in an address so `/%zz` resolves to the not-found page instead of crashing the
 * Router with the full address (including search tokens) in the error message.
 */
export const readableHref = (href: string): string => {
  const [, path = "", rest = ""] = PATH_AND_REST.exec(href) ?? [];
  const readablePath = Function.pipe(path, String.split("/"), Array.map(readableSegment), Array.join("/"));

  return `${readablePath}${rest}`;
};

/** Formats a not-found route's unmatched path with a leading slash for display copy. */
export const notFoundPath = (route: Types.ExtractTag<ApplicationRoute, "NotFound">): string => `/${route.params["*"]}`;
