import type { Block } from "foldkit";

import { LoggedOutBlock } from "./block.ts";
import { LoginBlock } from "./blocks/index.ts";
import { OutMessage } from "./message.ts";

export const LoginModelBinding = LoggedOutBlock.makeRequiredFieldBinding(LoginBlock, {
  field: "loginModel",
  init: {
    contextToArgs: ({ stopReminders, showsResetPage, resetToken }) => [stopReminders, showsResetPage, resetToken],
  },
}).withOutMessagePolicy({
  forward: LoggedOutBlock.makeOutMessageForward({
    SucceededLogin: ({ actor, stopReminders }) => OutMessage.SucceededLogin({ actor, stopReminders }),
  }),
});

export const LoggedOutComposition = LoggedOutBlock.makeComposition({
  bindings: [LoginModelBinding],
});

export type LoggedOutViewBuilder = Block.ViewBuilderFor<typeof LoggedOutComposition>;
