import * as Schema from "effect/Schema";
import { Block } from "foldkit";

import { ResetToken } from "../../domain/ResetToken.ts";
import { LoggedOutRoute } from "../../route.ts";
import { AuthSession } from "../../service/AuthSession.ts";
import { Message, OutMessage } from "./message.ts";
import { Model, Notice } from "./model.ts";

// @public -- emitted declarations of this Block's modules name the key (TS2527 without the export).
export const LoggedOutKey = Symbol("LoggedOut");

export const LoggedOutBlock = Block.make("LoggedOut", {
  key: LoggedOutKey,
  InitArgs: Schema.Tuple([LoggedOutRoute, Schema.Option(Notice)]),
  view: { kind: "Element" },
  effects: { services: [AuthSession] },
  operations: { informRouteChanged: Message.InformedOfRouteChange },
  Model,
  Message,
  OutMessage,
  ChildInitContext: Schema.Struct({
    stopReminders: Schema.Boolean,
    showsResetPage: Schema.Boolean,
    resetToken: Schema.Option(ResetToken),
  }),
});
