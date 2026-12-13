import * as Schema from "effect/Schema";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";

import { Actor } from "@pourover/auth/Identity";

import { NotFound } from "./components/NotFound.ts";
import { Notice } from "./domain/Notice.ts";
import { HomePage } from "./pages/HomePage.ts";
import { LoginPage } from "./pages/login/LoginPage.ts";
import { ApplicationRoute, LoggedOutRoute, LoginPageRoute, notFoundPath } from "./routes.ts";

const LoggedOutProps = Schema.Struct({ route: LoggedOutRoute, notice: Schema.Option(Notice) });

/** The address the login page was first placed with, or `null` while it has not been shown. */
const LoggedOutModel = Schema.Struct({ loginAt: Schema.NullOr(LoginPageRoute) });

type LoggedOutModel = typeof LoggedOutModel.Type;

const LoggedOutMessage = UiSchema.TaggedEnum({
  SucceededLoginLoginPage: { actor: Actor, stopReminders: Schema.Boolean },
  ChangedRoute: { route: LoggedOutRoute },
});

type LoggedOutMessage = typeof LoggedOutMessage.Type;

const LoggedOutEvents = UiSchema.TaggedEnum({
  SignedIn: { actor: Actor, stopReminders: Schema.Boolean },
});

type LoggedOutEvents = typeof LoggedOutEvents.Type;

/** The model with the login page first placed at `route`, when `route` shows it, unless it was placed before. */
const opened = (model: LoggedOutModel, route: LoggedOutRoute): LoggedOutModel => ({
  loginAt:
    model.loginAt ?? (LoggedOutRoute.guards.Login(route) || LoggedOutRoute.guards.ResetPassword(route) ? route : null),
});

/**
 * The signed-out shell: the home page with its notice, the login page and the 404. The login page is one instance for
 * `/login` and `/reset-password`, a bound child kept while the visitor is on another signed-out page, so a sign-in in
 * flight still finishes and the reset page's notice survives the move to the login page. It is bound the first time
 * one of its routes is shown, so it starts then and not with the shell.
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
      $.model.loginAt !== null &&
      Component.child(LoginPage, {
        props: { initialRoute: $.model.loginAt },
        onEmit: {
          SucceededLogin: ({ actor, stopReminders }) =>
            LoggedOutMessage.SucceededLoginLoginPage({ actor, stopReminders }),
        },
      }),
  }),
}).make({
  init: ($) => opened({ loginAt: null }, $.props.route),
  // Delivered before the shell renders the new route, so the login page is bound by then.
  onPropsChange: ({ route }) => LoggedOutMessage.ChangedRoute({ route }),
  update: ($, message) =>
    LoggedOutMessage.match(message, {
      ChangedRoute: ({ route }) => opened($.model, route),
      SucceededLoginLoginPage: ({ actor, stopReminders }) => $.emit(LoggedOutEvents.SignedIn({ actor, stopReminders })),
    }),
  view: (h) => {
    const { route, notice } = h.props;

    const loginPage = () => h.children.login();

    return h.div.class("py-8").children(
      LoggedOutRoute.match(route, {
        Home: () => HomePage(h, notice),
        Login: loginPage,
        ResetPassword: loginPage,
        NotFound: (notFound) =>
          NotFound(h, { path: notFoundPath(notFound), backHref: ApplicationRoute.Home.href(), backText: "Go Home" }),
      }),
    );
  },
});
