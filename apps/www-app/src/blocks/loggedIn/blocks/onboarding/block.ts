import * as Schema from "effect/Schema";
import { Block } from "foldkit";

import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

import { Onboarding } from "../../../../service/Onboarding.ts";
import { Message } from "./message.ts";
import { Model } from "./model.ts";
import { OutMessage } from "./outMessage.ts";

// @public -- emitted declarations of this Block's modules name the key (TS2527 without the export).
export const OnboardingKey = Symbol("Onboarding");

export const OnboardingBlock = Block.make("Onboarding", {
  key: OnboardingKey,
  InitArgs: Schema.Tuple([UserId, Schema.Boolean]),
  view: { kind: "Element" },
  effects: { services: [Onboarding, ClientOnboardingApi.Client] },
  operations: {
    informStopRemindersLink: Message.InformedOfStopRemindersLink,
    informWatchRestart: Message.InformedOfWatchRestart,
  },
  Model,
  Message,
  OutMessage,
});
