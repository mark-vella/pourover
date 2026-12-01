import { Update } from "foldkit";
import { modifyFields } from "foldkit/struct";

import { ApplicationRoute, carriesStopReminders } from "../../route.ts";
import { LoggedInBlock } from "./block.ts";
import { SignOut } from "./command.ts";
import { AccountModelBinding, LoggedInComposition, OnboardingModelBinding, watchesOnboarding } from "./composition.ts";
import { OutMessage } from "./message.ts";
import { Logout } from "./model.ts";

const { makeFieldsStep, makeNoopStep, makeOutMessageStep } = LoggedInBlock;

export const update = LoggedInComposition.makeUpdate({
  ClickedLogout: (model) =>
    Logout.guards.SigningOut(model.logout)
      ? { model }
      : { model: modifyFields(model, { logout: () => Logout.SigningOut() }), commands: [SignOut()] },

  SucceededSignOut: makeOutMessageStep(() => OutMessage.SignedOut()),

  FailedSignOut: makeFieldsStep(() => ({ logout: () => Logout.Failed() })),

  InformedOfRouteChange: (model, { route }) =>
    Update.combineSteps(model, [
      makeFieldsStep(() => ({ route: () => route })),
      !watchesOnboarding(model.route) && watchesOnboarding(route)
        ? OnboardingModelBinding.informWatchRestart()
        : makeNoopStep(),
      carriesStopReminders(route) ? OnboardingModelBinding.informStopRemindersLink() : makeNoopStep(),
      ApplicationRoute.guards.Account(route) ? AccountModelBinding.requestLoadSignedInEmail() : makeNoopStep(),
    ]),
});
