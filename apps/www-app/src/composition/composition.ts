import { ApplicationBlock } from "../block.ts";
import { LoggedInBinding } from "./loggedIn.ts";
import { LoggedOutBinding } from "./loggedOut.ts";

/** @internal */
export const ApplicationComposition = ApplicationBlock.makeComposition({
  bindings: [LoggedOutBinding, LoggedInBinding],
});
