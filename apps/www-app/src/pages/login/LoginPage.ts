import * as Schema from "effect/Schema";

import * as Component from "@effect/ui/Component";
import * as Html from "@effect/ui/html/Html";
import * as Router from "@effect/ui/Router";

import { LoginPageRoute } from "../../routes.ts";
import { RequestPasswordReset, ResetPassword, SendMagicLink, SignIn, SignUp } from "./command.ts";
import { LoginPageEvents, LoginPageMessage } from "./message.ts";
import { LoginPageModel, initModelAt } from "./model.ts";
import { update } from "./update.ts";
import { view } from "./view.ts";

/** The address the page opens at. Later addresses reach the page through its own Router Subscription. */
const LoginPageProps = Schema.Struct({ initialRoute: LoginPageRoute });

/** `/login` and `/reset-password`: sign in, sign up, a magic link, and the password reset. */
export const LoginPageNoDeps = Html.component({
  name: "LoginPage",
  props: LoginPageProps,
  model: LoginPageModel,
  message: LoginPageMessage,
  events: LoginPageEvents,
  restore: false,
}).make({
  init: ($) => initModelAt($.props.initialRoute),
  update,
  view,
  subscriptions: ({ props }) => [
    Router.subscription(LoginPageRoute, props.initialRoute, (route) => LoginPageMessage.ChangedRoute({ route })),
  ],
});

export const LoginPage = LoginPageNoDeps.pipe(
  Component.provide([SignIn.layer, SignUp.layer, SendMagicLink.layer, RequestPasswordReset.layer, ResetPassword.layer]),
);
