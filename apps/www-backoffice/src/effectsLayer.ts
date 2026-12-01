import * as Layer from "effect/Layer";

import { CreateEmployee, LoadExternal, LoadIdentity, NavigateInternal, SendMagicLink, SignOut } from "./command.ts";

export const EffectsLayer = Layer.mergeAll(
  NavigateInternal.layer,
  LoadExternal.layer,
  LoadIdentity.layer,
  SendMagicLink.layer,
  CreateEmployee.layer,
  SignOut.layer,
);
