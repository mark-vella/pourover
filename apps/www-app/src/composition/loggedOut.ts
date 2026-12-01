import { ApplicationBlock } from "../block.ts";
import { LoggedOutBlock } from "../blocks/index.ts";
import { RedirectToOnboarding } from "../command.ts";
import { ApplicationRoute } from "../route.ts";
import { BaseLoggedInBinding, BaseLoggedOutBinding } from "./bindings.ts";

const foldLoggedOutOutMessage = ApplicationBlock.makeOutMessageFold(LoggedOutBlock, {
  SucceededLogin: ({ actor, stopReminders }) =>
    ApplicationBlock.makeStep(() =>
      BaseLoggedInBinding.init({
        args: [ApplicationRoute.Onboarding({ stopReminders }), actor],
        toParentModel: (loggedIn) => loggedIn,
        commands: [RedirectToOnboarding()],
      }),
    ),
});

/** @internal */
export const LoggedOutBinding = BaseLoggedOutBinding.withOutMessagePolicy({
  fold: foldLoggedOutOutMessage,
});
