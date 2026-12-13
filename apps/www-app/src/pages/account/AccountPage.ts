import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as Router from "effect/ui/Router";

import { UserId } from "@pourover/onboarding/UserId";

import { ApplicationRoute, signedInRoute } from "../../routes.ts";
import * as AccountCommand from "./command.ts";
import { AccountPageEvents, AccountPageMessage } from "./message.ts";
import * as Model from "./model.ts";
import { update } from "./update.ts";
import { view } from "./view.ts";

/** Component that renders the account page without wired command layers, for scene tests. */
export const AccountPageNoDeps = Html.component({
  name: "AccountPage",
  props: Schema.Struct({ userId: UserId, initialRoute: ApplicationRoute }),
  model: Model.AccountPageModel,
  message: AccountPageMessage,
  events: AccountPageEvents,
  restore: false,
}).make({
  init: ($) => {
    const model = Model.initModel($.props.userId, signedInRoute($.props.initialRoute));

    const maybeLoading = Model.showsAccount(model.route) ? Model.startLoading(model) : Option.none();

    return Option.match(maybeLoading, {
      onNone: () => $.set(model),
      onSome: (loaded) => $.set(loaded).run(AccountCommand.LoadSignedInEmail.make()),
    });
  },
  update,
  view,
  subscriptions: (ctx) => [
    Router.subscription(ApplicationRoute, ctx.props.initialRoute, (route) =>
      AccountPageMessage.ChangedRoute({ route: signedInRoute(route) }),
    ),
  ],
});

/** Component that renders `/account` with all account command layers provided. */
export const AccountPage = AccountPageNoDeps.pipe(
  Component.provide([
    AccountCommand.LoadSignedInEmail.layer,
    AccountCommand.DeleteAccount.layer,
    AccountCommand.SignInAgain.layer,
    AccountCommand.SendSignInLink.layer,
    AccountCommand.WaitBeforeSendingLinkAgain.layer,
    AccountCommand.SignOutAfterDeletion.layer,
    AccountCommand.ChangePassword.layer,
  ]),
);
