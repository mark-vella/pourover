import * as Schema from "effect/Schema";
import { defineMessageUnion } from "foldkit/message";

import { Actor } from "@pourover/auth/Identity";

export const OutMessage = defineMessageUnion({
  SucceededLogin: { actor: Actor, stopReminders: Schema.Boolean },
});
