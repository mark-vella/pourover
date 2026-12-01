import * as Option from "effect/Option";
import { NotValidated } from "foldkit/fieldValidation";

import { redactPassword } from "../../../../domain/Password.ts";
import type { ResetToken } from "../../../../domain/ResetToken.ts";
import { LoginComposition } from "./composition.ts";
import { Mode, type Model, Submission } from "./model.ts";

export const initModel = (): Model => ({
  mode: Mode.SignIn(),
  name: NotValidated({ value: "" }),
  email: NotValidated({ value: "" }),
  password: NotValidated({ value: redactPassword("") }),
  submission: Submission.Idle(),
  stopReminders: false,
});

/** A link's token opens the new-password form. Whether it is still live, only the reset itself finds out. */
export const landedOn = (token: ResetToken) => ({
  mode: Mode.ChooseNewPassword({ token }),
  submission: Submission.Idle(),
});

/** The reset page without a token, as after a reload once the address is cleared, asks for a new link. */
const withoutToken = { mode: Mode.RequestReset(), submission: Submission.Idle() };

export const init = LoginComposition.makeInit(
  (stopReminders: boolean, showsResetPage: boolean, resetToken: Option.Option<ResetToken>) => ({
    model: {
      ...initModel(),
      stopReminders,
      ...Option.match(resetToken, { onNone: () => (showsResetPage ? withoutToken : {}), onSome: landedOn }),
    },
  }),
);
