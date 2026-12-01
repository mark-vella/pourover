import * as Schema from "effect/Schema";
import { defineMessageUnion } from "foldkit/message";

import { Actor } from "@pourover/auth/Identity";

import { LoggedOutRoute } from "../../route.ts";

export const Message = defineMessageUnion({
  InformedOfRouteChange: { route: LoggedOutRoute },
});

export const OutMessage = defineMessageUnion({
  SucceededLogin: { actor: Actor, stopReminders: Schema.Boolean },
});
