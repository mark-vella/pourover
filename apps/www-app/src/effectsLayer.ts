import * as Layer from "effect/Layer";

import {
  LoadExternal,
  NavigateInternal,
  RedirectToAccount,
  RedirectToHome,
  RedirectToLogin,
  RedirectToOnboarding,
  RedirectToResetPassword,
} from "./command.ts";

export const EffectsLayer = Layer.mergeAll(
  NavigateInternal.layer,
  LoadExternal.layer,
  RedirectToHome.layer,
  RedirectToLogin.layer,
  RedirectToOnboarding.layer,
  RedirectToAccount.layer,
  RedirectToResetPassword.layer,
);
