import { AccountBlock } from "./block.ts";
import { EffectsLayer } from "./effectsLayer.ts";
import { init } from "./init.ts";
import { update } from "./update.ts";
import { view } from "./view.ts";

export const layer = AccountBlock.makeLayer({
  init,
  update,
  view,
  EffectsLayer,
});
