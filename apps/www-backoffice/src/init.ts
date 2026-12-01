import { NotValidated } from "foldkit/fieldValidation";
import type { Url } from "foldkit/url";

import { LoadIdentity } from "./command.ts";
import { ApplicationComposition } from "./composition.ts";
import { Creation, type EmployeeForm, type Login, LoginRequest, Session } from "./model.ts";

export const initLogin = (): Login => ({ email: NotValidated({ value: "" }), request: LoginRequest.Idle() });

export const initEmployeeForm = (): EmployeeForm => ({
  name: NotValidated({ value: "" }),
  email: NotValidated({ value: "" }),
  creation: Creation.Idle(),
});

export const init = ApplicationComposition.makeInit((_url: Url) => ({
  model: { session: Session.Loading() },
  commands: [LoadIdentity()],
}));
