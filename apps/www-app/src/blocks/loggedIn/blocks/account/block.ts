import * as Schema from "effect/Schema";
import { Block } from "foldkit";

import { UserId } from "@pourover/onboarding/UserId";

import { AuthSession } from "../../../../service/AuthSession.ts";
import { Onboarding } from "../../../../service/Onboarding.ts";
import { Message } from "./message.ts";
import { Model } from "./model.ts";
import { OutMessage } from "./outMessage.ts";

// @public -- emitted declarations of this Block's modules name the key (TS2527 without the export).
export const AccountKey = Symbol("Account");

export const AccountBlock = Block.make("Account", {
  key: AccountKey,
  InitArgs: Schema.Tuple([UserId, Schema.Boolean, Schema.Boolean]),
  view: { kind: "Element" },
  effects: { services: [AuthSession, Onboarding] },
  operations: { requestLoadSignedInEmail: Message.RequestedLoadSignedInEmail },
  Model,
  Message,
  OutMessage,
});
