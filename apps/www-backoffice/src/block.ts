import * as Schema from "effect/Schema";
import { Block } from "foldkit";
import { Url } from "foldkit/url";

import { Message } from "./message.ts";
import { Model } from "./model.ts";
import { BackofficeSession } from "./service/BackofficeSession.ts";

// @public -- emitted declarations of this Block's modules name the key (TS2527 without the export).
export const ApplicationKey = Symbol("Application");

/** @internal */
export const ApplicationBlock = Block.make("Application", {
  key: ApplicationKey,
  InitArgs: Schema.Tuple([Url]),
  view: { kind: "Document" },
  effects: { services: [BackofficeSession] },
  Model,
  Message,
});
