import * as Schema from "effect/Schema";
import { Block } from "foldkit";

import { ResetToken } from "../../../../domain/ResetToken.ts";
import { AuthSession } from "../../../../service/AuthSession.ts";
import { Message } from "./message.ts";
import { Model } from "./model.ts";
import { OutMessage } from "./outMessage.ts";

// @public -- emitted declarations of this Block's modules name the key (TS2527 without the export).
export const LoginKey = Symbol("Login");

export const LoginBlock = Block.make("Login", {
  key: LoginKey,
  InitArgs: Schema.Tuple([Schema.Boolean, Schema.Boolean, Schema.Option(ResetToken)]),
  view: { kind: "Element" },
  effects: { services: [AuthSession] },
  operations: {
    informStopRemindersLink: Message.InformedOfStopRemindersLink,
    informResetLink: Message.InformedOfResetLink,
  },
  Model,
  Message,
  OutMessage,
});
