import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as String from "effect/String";
import { Route } from "foldkit";
import { defineRouteUnion, literal } from "foldkit/route";

import { ResetToken, redactResetToken } from "./domain/ResetToken.ts";

const StopReminders = Schema.Struct({ stopReminders: Schema.Boolean });

const StopRemindersQuery = Schema.Struct({ "stop-reminders": Schema.optionalKey(Schema.String) }).pipe(
  Schema.decodeTo(
    StopReminders,
    SchemaTransformation.transform({
      decode: (query) => ({ stopReminders: query["stop-reminders"] !== undefined }),
      encode: ({ stopReminders }) => (stopReminders ? { "stop-reminders": "" } : {}),
    }),
  ),
);

const LinkExpired = Schema.Struct({ linkExpired: Schema.Boolean });

// Better Auth's magic-link verify redirects an expired or used link to its callback with `?error=INVALID_TOKEN`.
const LinkErrorQuery = Schema.Struct({ error: Schema.optionalKey(Schema.String) }).pipe(
  Schema.decodeTo(
    LinkExpired,
    SchemaTransformation.transform({
      decode: (query) => ({ linkExpired: query.error === "INVALID_TOKEN" }),
      encode: ({ linkExpired }) => (linkExpired ? { error: "INVALID_TOKEN" } : {}),
    }),
  ),
);

/**
 * The mailed reset link, `/reset-password?token=…`. The page takes the token out of the address once it has it. An
 * empty `token` is no token, so that address opens the request form.
 */
const ResetLink = Schema.Struct({ token: Schema.Option(ResetToken) });

const ResetLinkQuery = Schema.Struct({ token: Schema.optionalKey(Schema.String) }).pipe(
  Schema.decodeTo(
    ResetLink,
    SchemaTransformation.transform({
      decode: (query) => ({
        token: Function.pipe(
          Option.fromNullishOr(query.token),
          Option.filter(String.isNonEmpty),
          Option.map(redactResetToken),
        ),
      }),
      encode: ({ token }) =>
        Option.match(token, { onNone: () => ({}), onSome: (value) => ({ token: Redacted.value(value) }) }),
    }),
  ),
);

export const ApplicationRoute = defineRouteUnion({
  Home: {},
  Login: StopReminders.fields,
  Onboarding: StopReminders.fields,
  Account: LinkExpired.fields,
  ResetPassword: ResetLink.fields,
  NotFound: { path: Schema.String },
});

const isStopRemindersRoute = ApplicationRoute.isAnyOf(["Login", "Onboarding"]);

export const carriesStopReminders = (route: typeof ApplicationRoute.Type): boolean =>
  isStopRemindersRoute(route) && route.stopReminders;

export const LoggedOutRoute = ApplicationRoute.subset(["Home", "Login", "ResetPassword", "NotFound"]);

export const LoggedInRoute = ApplicationRoute.subset(["Onboarding", "Account", "NotFound"]);

export const homeRouter = Function.pipe(Route.root, Route.mapTo(ApplicationRoute.Home));

export const loginRouter = Function.pipe(
  literal("login"),
  Route.query(StopRemindersQuery),
  Route.mapTo(ApplicationRoute.Login),
);

export const onboardingRouter = Function.pipe(
  literal("onboarding"),
  Route.query(StopRemindersQuery),
  Route.mapTo(ApplicationRoute.Onboarding),
);

export const accountRouter = Function.pipe(
  literal("account"),
  Route.query(LinkErrorQuery),
  Route.mapTo(ApplicationRoute.Account),
);

export const resetPasswordRouter = Function.pipe(
  literal("reset-password"),
  Route.query(ResetLinkQuery),
  Route.mapTo(ApplicationRoute.ResetPassword),
);

const routeParser = Route.oneOf(loginRouter, onboardingRouter, accountRouter, resetPasswordRouter, homeRouter);

export const urlToApplicationRoute = Route.parseUrlWithFallback(routeParser, ApplicationRoute.NotFound);
