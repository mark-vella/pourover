import * as Component from "@effect/ui/Component";
import * as Head from "@effect/ui/Head";
import * as Html from "@effect/ui/html/Html";

import { CreateEmployee, LoadIdentity, SendMagicLink, SignOut } from "./command.ts";
import { Message } from "./message.ts";
import { Model, Session } from "./model.ts";
import { update } from "./update.ts";
import { title, view } from "./view.ts";

export const AppNoDeps = Html.component({ name: "App", model: Model, message: Message, restore: false }).make({
  init: ($) => $.set({ session: Session.Loading() }).run(LoadIdentity.make()),
  update,
  view,
  head: ({ model }) => [Head.title(title(model.session))],
});

export const App = AppNoDeps.pipe(
  Component.provide([LoadIdentity.layer, SendMagicLink.layer, CreateEmployee.layer, SignOut.layer]),
);
