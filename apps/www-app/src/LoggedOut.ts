import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";

import { Actor } from "@pourover/auth/Identity";

import { NotFound } from "./components/NotFound.ts";
import { Notice } from "./domain/Notice.ts";
import { HomePage } from "./pages/HomePage.ts";
import { LoginPage } from "./pages/login/LoginPage.ts";
import * as Routes from "./routes.ts";

const LoggedOutProps = Schema.Struct({ route: Routes.LoggedOutRoute, maybeNotice: Schema.Option(Notice) });

type LoggedOutModel = typeof LoggedOutModel.Type;

const LoggedOutModel = Schema.Struct({ maybeLoginAt: Schema.Option(Routes.LoginPageRoute) });

type LoggedOutMessage = typeof LoggedOutMessage.Type;

const LoggedOutMessage = UiSchema.TaggedEnum({
  SucceededLoginLoginPage: { actor: Actor, stopReminders: Schema.Boolean },
  ChangedRoute: { route: Routes.LoggedOutRoute },
});

type LoggedOutEvents = typeof LoggedOutEvents.Type;

const LoggedOutEvents = UiSchema.TaggedEnum({
  SignedIn: { actor: Actor, stopReminders: Schema.Boolean },
});

const opened = (model: LoggedOutModel, route: Routes.LoggedOutRoute): LoggedOutModel => ({
  maybeLoginAt: Option.orElse(model.maybeLoginAt, () =>
    Routes.LoggedOutRoute.guards.Login(route) || Routes.LoggedOutRoute.guards.ResetPassword(route)
      ? Option.some(route)
      : Option.none(),
  ),
});

/**
 * Component that hosts the signed-out home page, login page, and 404 screen, binding the login page on its first visit
 * and keeping it alive across signed-out navigation so an in-flight sign-in or reset notice survives.
 */
export const LoggedOut = Html.component({
  name: "LoggedOut",
  props: LoggedOutProps,
  model: LoggedOutModel,
  message: LoggedOutMessage,
  events: LoggedOutEvents,
  restore: false,
  children: ($) => ({
    login:
      Option.isSome($.model.maybeLoginAt) &&
      Component.child(LoginPage, {
        props: { initialRoute: $.model.maybeLoginAt.value },
        onEmit: {
          SucceededLogin: (event) =>
            LoggedOutMessage.SucceededLoginLoginPage({ actor: event.actor, stopReminders: event.stopReminders }),
        },
      }),
  }),
}).make({
  init: ($) => opened({ maybeLoginAt: Option.none() }, $.props.route),
  // Delivered before the shell renders the new route, so the login page is bound by then.
  onPropsChange: (props) => LoggedOutMessage.ChangedRoute({ route: props.route }),
  update: ($, message) =>
    LoggedOutMessage.match(message, {
      ChangedRoute: (changed) => opened($.model, changed.route),
      SucceededLoginLoginPage: (succeeded) =>
        $.emit(LoggedOutEvents.SignedIn({ actor: succeeded.actor, stopReminders: succeeded.stopReminders })),
    }),
  view: (h) => {
    const { route, maybeNotice } = h.props;

    const loginPage = () => h.children.login();

    return h.div.class("py-8").children(
      Routes.LoggedOutRoute.match(route, {
        Home: () => HomePage(h, maybeNotice),
        Login: loginPage,
        ResetPassword: loginPage,
        NotFound: (notFound) =>
          NotFound(h, {
            path: Routes.notFoundPath(notFound),
            backHref: Routes.ApplicationRoute.Home.href(),
            backText: "Go Home",
          }),
      }),
    );
  },
});
