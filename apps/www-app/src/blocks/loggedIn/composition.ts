import type { Block } from "foldkit";

import { ApplicationRoute } from "../../route.ts";
import { LoggedInBlock } from "./block.ts";
import { AccountBlock, OnboardingBlock } from "./blocks/index.ts";
import { OutMessage } from "./message.ts";

export const watchesOnboarding = ApplicationRoute.guards.Onboarding;

export const OnboardingModelBinding = LoggedInBlock.makeRequiredFieldBinding(OnboardingBlock, {
  field: "onboardingModel",
  init: { contextToArgs: ({ userId, stopReminders }) => [userId, stopReminders] },
  subscriptions: { when: ({ route }) => watchesOnboarding(route) },
}).withOutMessagePolicy({
  forward: LoggedInBlock.makeOutMessageForward({
    LostSession: () => OutMessage.LostSession(),
    DeletedAccount: () => OutMessage.DeletedAccount(),
  }),
});

export const AccountModelBinding = LoggedInBlock.makeRequiredFieldBinding(AccountBlock, {
  field: "accountModel",
  init: { contextToArgs: ({ userId, showsAccount, linkExpired }) => [userId, showsAccount, linkExpired] },
}).withOutMessagePolicy({
  forward: LoggedInBlock.makeOutMessageForward({
    LostSession: () => OutMessage.LostSession(),
    DeletedAccount: () => OutMessage.DeletedAccount(),
  }),
});

export const LoggedInComposition = LoggedInBlock.makeComposition({
  bindings: [OnboardingModelBinding, AccountModelBinding],
});

export type LoggedInViewBuilder = Block.ViewBuilderFor<typeof LoggedInComposition>;
