import * as Option from "effect/Option";

import { ApplicationBlock } from "../block.ts";
import { LoggedInBlock } from "../blocks/index.ts";
import { Notice } from "../blocks/loggedOut/model.ts";
import { RedirectToHome, RedirectToLogin } from "../command.ts";
import { ApplicationRoute } from "../route.ts";
import { BaseLoggedInBinding, BaseLoggedOutBinding } from "./bindings.ts";

const foldLoggedInOutMessage = ApplicationBlock.makeOutMessageFold(LoggedInBlock, {
  SignedOut: () =>
    ApplicationBlock.makeStep(() =>
      BaseLoggedOutBinding.init({
        args: [ApplicationRoute.Home(), Option.none()],
        toParentModel: (loggedOut) => loggedOut,
        commands: [RedirectToHome()],
      }),
    ),
  DeletedAccount: () =>
    ApplicationBlock.makeStep(() =>
      BaseLoggedOutBinding.init({
        args: [ApplicationRoute.Home(), Option.some(Notice.AccountDeleted())],
        toParentModel: (loggedOut) => loggedOut,
        commands: [RedirectToHome()],
      }),
    ),
  LostSession: () =>
    ApplicationBlock.makeStep(() =>
      BaseLoggedOutBinding.init({
        args: [ApplicationRoute.Login({ stopReminders: false }), Option.none()],
        toParentModel: (loggedOut) => loggedOut,
        commands: [RedirectToLogin({ stopReminders: false })],
      }),
    ),
});

/** @internal */
export const LoggedInBinding = BaseLoggedInBinding.withOutMessagePolicy({
  fold: foldLoggedInOutMessage,
});
