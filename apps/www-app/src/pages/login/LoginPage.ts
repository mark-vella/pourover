import * as Schema from "effect/Schema";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as Router from "effect/ui/Router";

import { LoginPageRoute } from "../../routes.ts";
import * as LoginCommand from "./command.ts";
import { LoginPageEvents, LoginPageMessage } from "./message.ts";
import { LoginPageModel, initModelAt } from "./model.ts";
import { update } from "./update.ts";
import { view } from "./view.ts";

/** Component that renders the login and password-reset page without wired command layers, for tests. */
export const LoginPageNoDeps = Html.component({
  name: "LoginPage",
  props: Schema.Struct({ initialRoute: LoginPageRoute }),
  model: LoginPageModel,
  message: LoginPageMessage,
  events: LoginPageEvents,
  restore: false,
}).make({
  init: ($) => initModelAt($.props.initialRoute),
  update,
  view,
  subscriptions: (ctx) => [
    Router.subscription(LoginPageRoute, ctx.props.initialRoute, (route) => LoginPageMessage.ChangedRoute({ route })),
  ],
});

/** Component that renders `/login` and `/reset-password` with all authentication command layers provided. */
export const LoginPage = LoginPageNoDeps.pipe(
  Component.provide([
    LoginCommand.SignIn.layer,
    LoginCommand.SignUp.layer,
    LoginCommand.SendMagicLink.layer,
    LoginCommand.RequestPasswordReset.layer,
    LoginCommand.ResetPassword.layer,
  ]),
);
