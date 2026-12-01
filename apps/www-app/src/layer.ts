import * as Layer from "effect/Layer";

import { ApplicationBlock } from "./block.ts";
import { LoggedIn, LoggedOut } from "./blocks/index.ts";
import { EffectsLayer } from "./effectsLayer.ts";
import { init } from "./init.ts";
import { update } from "./update.ts";
import { view } from "./view.ts";

export const layer = ApplicationBlock.makeLayer({
  init,
  update,
  view,
  EffectsLayer,
}).pipe(Layer.provide(Layer.mergeAll(LoggedOut.layer, LoggedIn.layer)));
