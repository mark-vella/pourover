import { OnboardingBlock } from "./block.ts";
import { EffectsLayer } from "./effectsLayer.ts";
import { init } from "./init.ts";
import { subscriptions } from "./subscription.ts";
import { update } from "./update.ts";
import { view } from "./view.ts";

export const layer = OnboardingBlock.makeLayer({
  init,
  update,
  view,
  subscriptions,
  EffectsLayer,
});
