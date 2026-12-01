import * as Option from "effect/Option";
import { Update } from "foldkit";

import { carriesStopReminders } from "../../route.ts";
import { LoggedOutBlock } from "./block.ts";
import { LoggedOutComposition, LoginModelBinding } from "./composition.ts";
import { resetTokenOf } from "./init.ts";

const { makeFieldsStep, makeNoopStep } = LoggedOutBlock;

export const update = LoggedOutComposition.makeUpdate({
  InformedOfRouteChange: (model, { route }) =>
    Update.combineSteps(model, [
      makeFieldsStep(() => ({ route: () => route })),
      carriesStopReminders(route) ? LoginModelBinding.informStopRemindersLink() : makeNoopStep(),
      Option.match(resetTokenOf(route), {
        onNone: () => makeNoopStep(),
        onSome: (token) => LoginModelBinding.informResetLink({ token }),
      }),
    ]),
});
