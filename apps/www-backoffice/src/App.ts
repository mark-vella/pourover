import * as Component from "effect/ui/Component";
import * as Head from "effect/ui/Head";
import * as Html from "effect/ui/html/Html";

import * as Command from "./command.ts";
import { Message } from "./message.ts";
import { Model, Session } from "./model.ts";
import { update } from "./update.ts";
import { title, view } from "./view.ts";

/** Root backoffice component without command layers attached, used by pure story and scene tests. */
export const AppNoDeps = Html.component({ name: "App", model: Model, message: Message, restore: false }).make({
  init: ($) => $.set({ session: Session.Loading() }).run(Command.LoadIdentity.make()),
  update,
  view,
  head: (ctx) => [Head.title(title(ctx.model.session))],
});

/** Root backoffice component with all session and employee command layers provided. */
export const App = AppNoDeps.pipe(
  Component.provide([
    Command.LoadIdentity.layer,
    Command.SendMagicLink.layer,
    Command.CreateEmployee.layer,
    Command.SignOut.layer,
  ]),
);
