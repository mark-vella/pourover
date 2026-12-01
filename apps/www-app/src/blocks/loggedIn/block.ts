import * as Schema from "effect/Schema";
import { Block } from "foldkit";

import { Actor } from "@pourover/auth/Identity";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

import { LoggedInRoute } from "../../route.ts";
import { AuthSession } from "../../service/AuthSession.ts";
import { Onboarding } from "../../service/Onboarding.ts";
import { Message, OutMessage } from "./message.ts";
import { Model } from "./model.ts";

// @public -- emitted declarations of this Block's modules name the key (TS2527 without the export).
export const LoggedInKey = Symbol("LoggedIn");

export const LoggedInBlock = Block.make("LoggedIn", {
  key: LoggedInKey,
  InitArgs: Schema.Tuple([LoggedInRoute, Actor]),
  view: { kind: "Element" },
  effects: { services: [AuthSession, Onboarding, ClientOnboardingApi.Client] },
  operations: { informRouteChanged: Message.InformedOfRouteChange },
  Model,
  Message,
  OutMessage,
  ChildInitContext: Schema.Struct({
    userId: UserId,
    stopReminders: Schema.Boolean,
    showsAccount: Schema.Boolean,
    linkExpired: Schema.Boolean,
  }),
});
