import * as Match from "effect/Match";

import { ApplicationComposition, LoggedInBinding, LoggedOutBinding } from "./composition/index.ts";
import type { Model } from "./model.ts";

export const title = (model: typeof Model.Type): string =>
  Match.value(model.route).pipe(
    Match.tag("Home", () => "Pourover"),
    Match.orElse(({ _tag }) => `${_tag} | Pourover`),
  );

/** @internal */
export const view = ApplicationComposition.makeView((model, h) => ({
  title: title(model),
  body: h.div(
    [h.Class("min-h-screen bg-gray-100")],
    [
      Match.value(model).pipe(
        Match.tagsExhaustive({
          LoggedOut: (loggedOutModel) =>
            h.block(LoggedOutBinding.embedView({ slotId: "logged-out", model: loggedOutModel })),
          LoggedIn: (loggedInModel) =>
            h.block(LoggedInBinding.embedView({ slotId: "logged-in", model: loggedInModel })),
        }),
      ),
    ],
  ),
}));
