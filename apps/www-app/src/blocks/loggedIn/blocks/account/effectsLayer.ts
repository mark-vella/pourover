import * as Layer from "effect/Layer";

import {
  ChangePassword,
  DeleteAccount,
  FocusPasswordField,
  LoadSignedInEmail,
  SendSignInLink,
  SignInAgain,
  SignOutAfterDeletion,
  WaitBeforeSendingLinkAgain,
} from "./command.ts";

export const EffectsLayer = Layer.mergeAll(
  LoadSignedInEmail.layer,
  DeleteAccount.layer,
  FocusPasswordField.layer,
  SignInAgain.layer,
  SendSignInLink.layer,
  WaitBeforeSendingLinkAgain.layer,
  SignOutAfterDeletion.layer,
  ChangePassword.layer,
);
