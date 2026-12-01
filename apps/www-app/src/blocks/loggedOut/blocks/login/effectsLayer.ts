import * as Layer from "effect/Layer";

import {
  FocusFirstField,
  LeaveResetPage,
  RequestPasswordReset,
  ResetPassword,
  SendMagicLink,
  SignIn,
  SignUp,
} from "./command.ts";

export const EffectsLayer = Layer.mergeAll(
  SignIn.layer,
  SignUp.layer,
  SendMagicLink.layer,
  RequestPasswordReset.layer,
  ResetPassword.layer,
  LeaveResetPage.layer,
  FocusFirstField.layer,
);
