import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Command from "effect/ui/Command";
import * as Head from "effect/ui/Head";
import * as Html from "effect/ui/html/Html";
import * as Router from "effect/ui/Router";
import * as UiSchema from "effect/ui/UiSchema";

import { Actor } from "@pourover/auth/Identity";

import { Notice } from "./domain/Notice.ts";
import * as Landing from "./Landing.ts";
import { LoggedIn } from "./LoggedIn.ts";
import { LoggedOut } from "./LoggedOut.ts";
import * as Routes from "./routes.ts";
import { AuthSession } from "./service/AuthSession.ts";

/** Root application session state holding the active shell route, last router address, and actor or notice. */
export type AppModel = typeof AppModel.Type;

/**
 * Schema for the root application session state. The root's own landing redirect leaves `route` and `address` as they
 * are so a page bound after it still sees the address carrying reminder-stop, expired-link, or reset-token state.
 */
export const AppModel = UiSchema.TaggedEnum({
  LoggedOut: { route: Routes.LoggedOutRoute, address: Routes.ApplicationRoute, notice: Schema.Option(Notice) },
  LoggedIn: { route: Routes.LoggedInRoute, address: Routes.ApplicationRoute, actor: Actor },
});

const AppProps = Schema.Struct({ route: Routes.ApplicationRoute, maybeActor: Schema.Option(Actor) });

/** Effect that resolves the initial route and session actor, falling back to signed-out when authentication is unavailable. */
export const appProps = Effect.gen(function* () {
  const route = yield* Router.currentRoute(Routes.ApplicationRoute);
  const authSession = yield* AuthSession;

  const maybeActor = yield* authSession.current.pipe(
    Effect.catchTag("AuthenticationUnavailable", () =>
      Effect.logWarning("Session check failed; starting signed out").pipe(Effect.andThen(Effect.succeedNone)),
    ),
  );

  return { route, maybeActor };
});

type AppMessage = typeof AppMessage.Type;

const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: Routes.ApplicationRoute },
  SignedInLoggedOut: { actor: Actor, stopReminders: Schema.Boolean },
  SignedOutLoggedIn: {},
  LostSessionLoggedIn: {},
  DeletedAccountLoggedIn: {},
});

const replaceWith = (route: Routes.ApplicationRoute) =>
  Router.replace(Routes.ApplicationRoute, route).pipe(Command.asNoop);

const isSameAddress = (left: Routes.ApplicationRoute, right: Routes.ApplicationRoute): boolean =>
  Routes.ApplicationRoute.print(left) === Routes.ApplicationRoute.print(right);

const landingFor = (
  model: AppModel,
  address: Routes.ApplicationRoute,
): Landing.Landing<Routes.LoggedOutRoute> | Landing.Landing<Routes.LoggedInRoute> =>
  AppModel.guards.LoggedIn(model) ? Landing.signedInLanding(address) : Landing.signedOutLanding(address);

const landedAt = (model: AppModel, address: Routes.ApplicationRoute): AppModel =>
  AppModel.match(model, {
    LoggedOut: (loggedOut) =>
      AppModel.LoggedOut({ ...loggedOut, route: Landing.signedOutLanding(address).route, address }),
    LoggedIn: (loggedIn) => AppModel.LoggedIn({ ...loggedIn, route: Landing.signedInLanding(address).route, address }),
  });

const redirectOf = (model: AppModel): Option.Option<Routes.ApplicationRoute> =>
  landingFor(model, model.address).redirect;

const signedOutAt = (route: Routes.LoggedOutRoute, notice: Option.Option<Notice>) =>
  AppModel.LoggedOut({ route, address: route, notice });

const title = (model: AppModel): string =>
  Predicate.isTagged(model.route, "Home") ? "Pourover" : `${model.route._tag} | Pourover`;

/** Component that mounts the root application shell, synchronizing session state, redirects, and document title with the Router. */
export const App = Html.component({
  name: "App",
  props: AppProps,
  model: AppModel,
  message: AppMessage,
  restore: false,
}).make({
  init: ($) => {
    const { route, maybeActor } = $.props;

    const model = Option.match(maybeActor, {
      onNone: () =>
        AppModel.LoggedOut({ route: Landing.signedOutLanding(route).route, address: route, notice: Option.none() }),
      onSome: (actor) => AppModel.LoggedIn({ route: Landing.signedInLanding(route).route, address: route, actor }),
    });

    return Option.match(redirectOf(model), {
      onNone: () => model,
      onSome: (redirect) => $.set(model).run(replaceWith(redirect)),
    });
  },

  update: ($, message) => {
    const land = (model: AppModel) =>
      Option.match(redirectOf(model), {
        onNone: () => $.set(model),
        onSome: (redirect) => $.set(model).run(replaceWith(redirect)),
      });

    return AppMessage.match(message, {
      // The delivery of the root's own landing redirect changes nothing the landing has not already shown.
      ChangedRoute: (changed) =>
        Option.exists(redirectOf($.model), (redirect) => isSameAddress(redirect, changed.route))
          ? $.model
          : land(landedAt($.model, changed.route)),

      // The onboarding page reads the stop from the address of the login page it was asked on.
      SignedInLoggedOut: (signedIn) => {
        const address = Routes.ApplicationRoute.Login({ search: Routes.stopRemindersSearch(signedIn.stopReminders) });

        return land(
          AppModel.LoggedIn({ route: Landing.signedInLanding(address).route, address, actor: signedIn.actor }),
        );
      },

      SignedOutLoggedIn: () =>
        $.set(signedOutAt(Routes.LoggedOutRoute.Home(), Option.none())).run(
          replaceWith(Routes.ApplicationRoute.Home()),
        ),

      DeletedAccountLoggedIn: () =>
        $.set(signedOutAt(Routes.LoggedOutRoute.Home(), Option.some(Notice.AccountDeleted()))).run(
          replaceWith(Routes.ApplicationRoute.Home()),
        ),

      LostSessionLoggedIn: () =>
        $.set(signedOutAt(Routes.LoggedOutRoute.Login(), Option.none())).run(
          replaceWith(Routes.ApplicationRoute.Login()),
        ),
    });
  },

  subscriptions: (ctx) => [
    Router.subscription(Routes.ApplicationRoute, ctx.model.address, (route) => AppMessage.ChangedRoute({ route })),
  ],

  head: (ctx) => [Head.title(title(ctx.model))],

  view: (h, model) =>
    h.div.class("min-h-screen bg-gray-100").children(
      AppModel.match(model, {
        LoggedOut: (loggedOut) =>
          LoggedOut(h, {
            props: { route: loggedOut.route, maybeNotice: loggedOut.notice },
            onEmit: {
              SignedIn: (event) =>
                AppMessage.SignedInLoggedOut({ actor: event.actor, stopReminders: event.stopReminders }),
            },
          }),
        LoggedIn: (loggedIn) =>
          LoggedIn(h, {
            props: { route: loggedIn.route, address: loggedIn.address, actor: loggedIn.actor },
            onEmit: {
              SignedOut: () => AppMessage.SignedOutLoggedIn(),
              LostSession: () => AppMessage.LostSessionLoggedIn(),
              DeletedAccount: () => AppMessage.DeletedAccountLoggedIn(),
            },
          }),
      }),
    ),
});
