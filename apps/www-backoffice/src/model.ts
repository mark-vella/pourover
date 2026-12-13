import * as Schema from "effect/Schema";

import * as UiSchema from "@effect/ui/UiSchema";

import { BackofficeIdentity, EmployeeAccount } from "@pourover/auth/BackofficeRpcs";
import { Field, NotValidated } from "@pourover/ui-www/Field";

export const LoginRequest = UiSchema.TaggedEnum({
  Idle: {},
  Sending: {},
  Sent: { email: Schema.String },
  Refused: {},
  Unavailable: {},
});

export type LoginRequest = typeof LoginRequest.Type;

export const Login = Schema.Struct({ email: Field(Schema.String), request: LoginRequest });

export type Login = typeof Login.Type;

export const Creation = UiSchema.TaggedEnum({
  Idle: {},
  Creating: { email: Schema.String },
  Created: { account: EmployeeAccount },
  Duplicate: { email: Schema.String, userId: Schema.String },
  Rejected: {},
  Uncertain: { email: Schema.String },
});

export type Creation = typeof Creation.Type;

export const EmployeeForm = Schema.Struct({
  name: Field(Schema.String),
  email: Field(Schema.String),
  creation: Creation,
});

export type EmployeeForm = typeof EmployeeForm.Type;

export const Session = UiSchema.TaggedEnum({
  Loading: {},
  SignedOut: { login: Login, ended: Schema.Boolean },
  Denied: {},
  Unavailable: {},
  SigningOut: {},
  SignOutUnconfirmed: {},
  SignedIn: { identity: BackofficeIdentity, form: EmployeeForm },
});

export type Session = typeof Session.Type;

export const Model = Schema.Struct({ session: Session });

export type Model = typeof Model.Type;

export const initLogin = (): Login => ({ email: NotValidated({ value: "" }), request: LoginRequest.Idle() });

export const initEmployeeForm = (): EmployeeForm => ({
  name: NotValidated({ value: "" }),
  email: NotValidated({ value: "" }),
  creation: Creation.Idle(),
});
