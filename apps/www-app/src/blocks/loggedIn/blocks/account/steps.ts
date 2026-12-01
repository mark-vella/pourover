import * as Array from "effect/Array";
import { modifyFields } from "foldkit/struct";

import { AccountBlock } from "./block.ts";
import { LoadSignedInEmail } from "./command.ts";
import { Identity } from "./model.ts";

const { makeStep } = AccountBlock;

const isLoadable = Identity.isAnyOf(["NotLoaded", "Unavailable"]);

export const loadSignedInEmailStep = makeStep((model) => ({
  model: modifyFields(model, { identity: (identity) => (isLoadable(identity) ? Identity.Loading() : identity) }),
  commands: Array.filter([LoadSignedInEmail()], () => isLoadable(model.identity)),
}));
