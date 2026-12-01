import * as Layer from "effect/Layer";

import { LoggedInBlock } from "./block.ts";
import { Account, Onboarding } from "./blocks/index.ts";
import { EffectsLayer } from "./effectsLayer.ts";
import { init } from "./init.ts";
import { update } from "./update.ts";
import { view } from "./view.ts";

export const layer = LoggedInBlock.makeLayer({
  init,
  update,
  view,
  EffectsLayer,
}).pipe(Layer.provide(Layer.mergeAll(Onboarding.layer, Account.layer)));
