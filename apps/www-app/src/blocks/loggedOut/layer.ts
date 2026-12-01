import * as Layer from "effect/Layer";

import { LoggedOutBlock } from "./block.ts";
import { Login } from "./blocks/index.ts";
import { init } from "./init.ts";
import { update } from "./update.ts";
import { view } from "./view.ts";

export const layer = LoggedOutBlock.makeLayer({
  init,
  update,
  view,
}).pipe(Layer.provide(Login.layer));
