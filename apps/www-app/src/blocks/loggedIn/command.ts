import * as Effect from "effect/Effect";

import { AuthSession } from "../../service/AuthSession.ts";
import { LoggedInBlock } from "./block.ts";
import { Message } from "./message.ts";

export const SignOut = LoggedInBlock.makeCommand("SignOut", {
  messages: [Message.SucceededSignOut, Message.FailedSignOut],
  handler: function* () {
    const authSession = yield* AuthSession;

    return () =>
      authSession.signOut.pipe(
        Effect.as(Message.SucceededSignOut()),
        Effect.catchTag("AuthenticationUnavailable", () => Effect.succeed(Message.FailedSignOut())),
      );
  },
});
