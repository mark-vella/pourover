import * as Match from "effect/Match";

import { notFoundView } from "../../notFoundView.ts";
import { homeRouter } from "../../route.ts";
import { LoggedOutComposition, LoginModelBinding } from "./composition.ts";
import * as Home from "./page/home.ts";

export const view = LoggedOutComposition.makeView((model, h) =>
  h.div(
    [h.Class("py-8")],
    [
      Match.value(model.route).pipe(
        Match.tagsExhaustive({
          Home: () => Home.view(model.maybeNotice, h),
          Login: () => h.block(LoginModelBinding.embedView({ slotId: "login", model: model.loginModel })),
          ResetPassword: () => h.block(LoginModelBinding.embedView({ slotId: "login", model: model.loginModel })),
          NotFound: ({ path }) => notFoundView(path, homeRouter(), "Go Home", h),
        }),
      ),
    ],
  ),
);
