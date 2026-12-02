import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import * as Command from "@effect/ui/Command";
import * as Head from "@effect/ui/Head";
import * as Html from "@effect/ui/html/Html";
import * as Router from "@effect/ui/Router";
import * as UiSchema from "@effect/ui/UiSchema";

import { Actor } from "@pourover/auth/Identity";

import { Notice } from "./domain/Notice.ts";
import { type Landing, signedInLanding, signedOutLanding } from "./Landing.ts";
import { LoggedIn } from "./LoggedIn.ts";
import { LoggedOut } from "./LoggedOut.ts";
import { ApplicationRoute, LoggedInRoute, LoggedOutRoute, stopRemindersSearch } from "./routes.ts";
import { AuthSession } from "./service/AuthSession.ts";

/**
 * The session and what its shell shows. `route` is the route the shell shows, from the landing; `address` is the
 * address the Router held when the root last took a route from it. The root's own landing redirect leaves both as
 * they are, so a page first placed after it still gets the address that carried the reminder stop, the expired link or
 * the reset token.
 */
export const AppModel = UiSchema.TaggedEnum({
  LoggedOut: { route: LoggedOutRoute, address: ApplicationRoute, notice: Schema.Option(Notice) },
  LoggedIn: { route: LoggedInRoute, address: ApplicationRoute, actor: Actor },
});

export type AppModel = typeof AppModel.Type;

/** The Router's address when the app starts, and who the session check found, none when it failed. */
const AppProps = Schema.Struct({ route: ApplicationRoute, maybeActor: Schema.Option(Actor) });

export const appProps = Effect.gen(function* () {
  const route = yield* Router.currentRoute(ApplicationRoute);
  const authSession = yield* AuthSession;

  const maybeActor = yield* authSession.current.pipe(
    Effect.catchTag("AuthenticationUnavailable", () =>
      Effect.logWarning("Session check failed; starting signed out").pipe(Effect.andThen(Effect.succeedNone)),
    ),
  );

  return { route, maybeActor };
});

const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: ApplicationRoute },
  SignedInLoggedOut: { actor: Actor, stopReminders: Schema.Boolean },
  SignedOutLoggedIn: {},
  LostSessionLoggedIn: {},
  DeletedAccountLoggedIn: {},
});

type AppMessage = typeof AppMessage.Type;

const replaceWith = (route: ApplicationRoute) => Router.replace(ApplicationRoute, route).pipe(Command.asNoop);

const isSameAddress = (left: ApplicationRoute, right: ApplicationRoute): boolean =>
  ApplicationRoute.print(left) === ApplicationRoute.print(right);

/** The landing at `address` for the session `model` holds. */
const landingFor = (model: AppModel, address: ApplicationRoute): Landing<LoggedOutRoute> | Landing<LoggedInRoute> =>
  AppModel.guards.LoggedIn(model) ? signedInLanding(address) : signedOutLanding(address);

/** The session's state at `address`, as its landing shows it. */
const landedAt = (model: AppModel, address: ApplicationRoute): AppModel =>
  AppModel.match(model, {
    LoggedOut: (loggedOut) => AppModel.LoggedOut({ ...loggedOut, route: signedOutLanding(address).route, address }),
    LoggedIn: (loggedIn) => AppModel.LoggedIn({ ...loggedIn, route: signedInLanding(address).route, address }),
  });

/** The address the session's landing replaces its own with, if any. */
const redirectOf = (model: AppModel): Option.Option<ApplicationRoute> => landingFor(model, model.address).redirect;

const signedOutAt = (route: LoggedOutRoute, notice: Option.Option<Notice>) =>
  AppModel.LoggedOut({ route, address: route, notice });

const title = (model: AppModel): string =>
  Predicate.isTagged(model.route, "Home") ? "Pourover" : `${model.route._tag} | Pourover`;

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
      onNone: () => AppModel.LoggedOut({ route: signedOutLanding(route).route, address: route, notice: Option.none() }),
      onSome: (actor) => AppModel.LoggedIn({ route: signedInLanding(route).route, address: route, actor }),
    });

    return Option.match(redirectOf(model), {
      onNone: () => model,
      onSome: (redirect) => $.set(model).run(replaceWith(redirect)),
    });
  },

  update: ($, message) => {
    /** Shows the session at its address, and replaces the address when its landing asks to. */
    const land = (model: AppModel) =>
      Option.match(redirectOf(model), {
        onNone: () => $.set(model),
        onSome: (redirect) => $.set(model).run(replaceWith(redirect)),
      });

    return AppMessage.match(message, {
      // The delivery of the root's own landing redirect changes nothing the landing has not already shown.
      ChangedRoute: ({ route }) =>
        Option.exists(redirectOf($.model), (redirect) => isSameAddress(redirect, route))
          ? $.model
          : land(landedAt($.model, route)),

      // The onboarding page reads the stop from the address of the login page it was asked on.
      SignedInLoggedOut: ({ actor, stopReminders }) => {
        const address = ApplicationRoute.Login({ search: stopRemindersSearch(stopReminders) });

        return land(AppModel.LoggedIn({ route: signedInLanding(address).route, address, actor }));
      },

      SignedOutLoggedIn: () =>
        $.set(signedOutAt(LoggedOutRoute.Home(), Option.none())).run(replaceWith(ApplicationRoute.Home())),

      DeletedAccountLoggedIn: () =>
        $.set(signedOutAt(LoggedOutRoute.Home(), Option.some(Notice.AccountDeleted()))).run(
          replaceWith(ApplicationRoute.Home()),
        ),

      LostSessionLoggedIn: () =>
        $.set(signedOutAt(LoggedOutRoute.Login(), Option.none())).run(replaceWith(ApplicationRoute.Login())),
    });
  },

  subscriptions: ({ model }) => [
    Router.subscription(ApplicationRoute, model.address, (route) => AppMessage.ChangedRoute({ route })),
  ],

  head: ({ model }) => [Head.title(title(model))],

  view: (h, model) =>
    h.div.class("min-h-screen bg-gray-100").children(
      AppModel.match(model, {
        LoggedOut: ({ route, notice }) =>
          LoggedOut(h, {
            props: { route, notice },
            onEmit: {
              SignedIn: ({ actor, stopReminders }) => AppMessage.SignedInLoggedOut({ actor, stopReminders }),
            },
          }),
        LoggedIn: ({ route, address, actor }) =>
          LoggedIn(h, {
            props: { route, address, actor },
            onEmit: {
              SignedOut: () => AppMessage.SignedOutLoggedIn(),
              LostSession: () => AppMessage.LostSessionLoggedIn(),
              DeletedAccount: () => AppMessage.DeletedAccountLoggedIn(),
            },
          }),
      }),
    ),
});
