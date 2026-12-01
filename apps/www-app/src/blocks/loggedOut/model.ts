import * as Schema from "effect/Schema";
import { defineTaggedUnion, taggedStruct } from "foldkit/schema";

import { LoggedOutRoute } from "../../route.ts";
import { LoginBlock } from "./blocks/index.ts";

export const Notice = defineTaggedUnion({
  AccountDeleted: {},
});

export type Notice = typeof Notice.Type;

export const Model = taggedStruct("LoggedOut", {
  route: LoggedOutRoute,
  maybeNotice: Schema.Option(Notice),
  loginModel: LoginBlock.Model,
});
