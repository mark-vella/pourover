import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as Component from "@effect/ui/Component";
import * as Html from "@effect/ui/html/Html";
import * as Router from "@effect/ui/Router";

import { UserId } from "@pourover/onboarding/UserId";

import { ApplicationRoute, signedInRoute } from "../../routes.ts";
import {
  ChangePassword,
  DeleteAccount,
  LoadSignedInEmail,
  SendSignInLink,
  SignInAgain,
  SignOutAfterDeletion,
  WaitBeforeSendingLinkAgain,
} from "./command.ts";
import { AccountPageEvents, AccountPageMessage } from "./message.ts";
import { AccountPageModel, initModel, showsAccount, startLoading } from "./model.ts";
import { update } from "./update.ts";
import { view } from "./view.ts";

/**
 * The signed-in user and the address the page opens at, as the Router holds it. Later addresses reach the page through
 * its own Router Subscription. The page holds each address as `signedInRoute` reads it.
 */
const AccountPageProps = Schema.Struct({ userId: UserId, initialRoute: ApplicationRoute });

/** `/account`: who is signed in, the password change, and the account's deletion with its sign-in again. */
export const AccountPageNoDeps = Html.component({
  name: "AccountPage",
  props: AccountPageProps,
  model: AccountPageModel,
  message: AccountPageMessage,
  events: AccountPageEvents,
  restore: false,
}).make({
  init: ($) => {
    const model = initModel($.props.userId, signedInRoute($.props.initialRoute));

    const loading = showsAccount(model.route) ? startLoading(model) : Option.none();

    return Option.match(loading, {
      onNone: () => $.set(model),
      onSome: (loaded) => $.set(loaded).run(LoadSignedInEmail.make()),
    });
  },
  update,
  view,
  subscriptions: ({ props }) => [
    Router.subscription(ApplicationRoute, props.initialRoute, (route) =>
      AccountPageMessage.ChangedRoute({ route: signedInRoute(route) }),
    ),
  ],
});

export const AccountPage = AccountPageNoDeps.pipe(
  Component.provide([
    LoadSignedInEmail.layer,
    DeleteAccount.layer,
    SignInAgain.layer,
    SendSignInLink.layer,
    WaitBeforeSendingLinkAgain.layer,
    SignOutAfterDeletion.layer,
    ChangePassword.layer,
  ]),
);
