import * as Schema from "effect/Schema";
import { Field } from "foldkit/fieldValidation";
import { defineTaggedUnion } from "foldkit/schema";

import { BackofficeIdentity, EmployeeAccount } from "@pourover/auth/BackofficeRpcs";

export const LoginRequest = defineTaggedUnion({
  Idle: {},
  Sending: {},
  Sent: { email: Schema.String },
  Refused: {},
  Unavailable: {},
});

export type LoginRequest = typeof LoginRequest.Type;

export const Login = Schema.Struct({ email: Field(Schema.String), request: LoginRequest });

export type Login = typeof Login.Type;

export const Creation = defineTaggedUnion({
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

export const Session = defineTaggedUnion({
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
