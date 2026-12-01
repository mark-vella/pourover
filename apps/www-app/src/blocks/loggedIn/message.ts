import { defineMessageUnion } from "foldkit/message";

import { LoggedInRoute } from "../../route.ts";

export const Message = defineMessageUnion({
  ClickedLogout: {},
  SucceededSignOut: {},
  FailedSignOut: {},
  InformedOfRouteChange: { route: LoggedInRoute },
});

export const OutMessage = defineMessageUnion({
  SignedOut: {},
  LostSession: {},
  DeletedAccount: {},
});
