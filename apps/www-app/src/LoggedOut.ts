import * as Schema from "effect/Schema";

import * as Html from "@effect/ui/html/Html";
import * as UiSchema from "@effect/ui/UiSchema";

import { Actor } from "@pourover/auth/Identity";

import { NotFound } from "./components/NotFound.ts";
import { Notice } from "./domain/Notice.ts";
import { HomePage } from "./pages/HomePage.ts";
import { LoginPage } from "./pages/login/LoginPage.ts";
import { ApplicationRoute, LoggedOutRoute, type LoginPageRoute, notFoundPath } from "./routes.ts";

const LoggedOutProps = Schema.Struct({ route: LoggedOutRoute, notice: Schema.Option(Notice) });

const LoggedOutMessage = UiSchema.TaggedEnum({
  SucceededLoginLoginPage: { actor: Actor, stopReminders: Schema.Boolean },
});

type LoggedOutMessage = typeof LoggedOutMessage.Type;

const LoggedOutEvents = UiSchema.TaggedEnum({
  SignedIn: { actor: Actor, stopReminders: Schema.Boolean },
});

type LoggedOutEvents = typeof LoggedOutEvents.Type;

/**
 * The signed-out shell: the home page with its notice, the login page and the 404. The login page is one instance for
 * `/login` and `/reset-password`, kept while the visitor is on another signed-out page, so a sign-in in flight still
 * finishes and the reset page's notice survives the move to the login page.
 */
export const LoggedOut = Html.component({
  name: "LoggedOut",
  props: LoggedOutProps,
  model: Schema.Null,
  message: LoggedOutMessage,
  events: LoggedOutEvents,
  restore: false,
}).make({
  init: () => null,
  update: ($, message) =>
    LoggedOutMessage.match(message, {
      SucceededLoginLoginPage: ({ actor, stopReminders }) => $.emit(LoggedOutEvents.SignedIn({ actor, stopReminders })),
    }),
  view: (h) => {
    const { route, notice } = h.props;

    const loginPage = (initialRoute: LoginPageRoute) =>
      h.keepAlive((s) =>
        LoginPage(s, {
          props: { initialRoute },
          onEmit: {
            SucceededLogin: ({ actor, stopReminders }) =>
              LoggedOutMessage.SucceededLoginLoginPage({ actor, stopReminders }),
          },
        }),
      );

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
