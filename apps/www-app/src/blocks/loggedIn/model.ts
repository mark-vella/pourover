import { defineTaggedUnion, taggedStruct } from "foldkit/schema";

import { Actor } from "@pourover/auth/Identity";

import { LoggedInRoute } from "../../route.ts";
import { AccountBlock, OnboardingBlock } from "./blocks/index.ts";

export const Logout = defineTaggedUnion({
  Idle: {},
  SigningOut: {},
  Failed: {},
});

export const Model = taggedStruct("LoggedIn", {
  route: LoggedInRoute,
  actor: Actor,
  logout: Logout,
  onboardingModel: OnboardingBlock.Model,
  accountModel: AccountBlock.Model,
});
