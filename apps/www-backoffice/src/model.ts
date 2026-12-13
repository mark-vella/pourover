import * as Schema from "effect/Schema";
import * as UiSchema from "effect/ui/UiSchema";

import { BackofficeIdentity, EmployeeAccount } from "@pourover/auth/BackofficeRpcs";
import { Field, NotValidated } from "@pourover/ui-www/Field";

/** Status of a backoffice magic-link sign-in request. */
export type LoginRequest = typeof LoginRequest.Type;

/** Schema for the status of a backoffice magic-link sign-in request. */
export const LoginRequest = UiSchema.TaggedEnum({
  Idle: {},
  Sending: {},
  Sent: { email: Schema.String },
  Refused: {},
  Unavailable: {},
});

/** Form state for requesting a backoffice magic-link sign-in email. */
export type Login = typeof Login.Type;

/** Schema for the backoffice magic-link sign-in form state. */
export const Login = Schema.Struct({ email: Field(Schema.String), request: LoginRequest });

/** Outcome state of an employee-account creation submission. */
export type Creation = typeof Creation.Type;

/** Schema for the outcome state of an employee-account creation submission. */
export const Creation = UiSchema.TaggedEnum({
  Idle: {},
  Creating: { email: Schema.String },
  Created: { account: EmployeeAccount },
  Duplicate: { email: Schema.String, userId: Schema.String },
  Rejected: {},
  Uncertain: { email: Schema.String },
});

/** Form state for creating a new passwordless employee account. */
export type EmployeeForm = typeof EmployeeForm.Type;

/** Schema for the employee-account creation form state. */
export const EmployeeForm = Schema.Struct({
  name: Field(Schema.String),
  email: Field(Schema.String),
  creation: Creation,
});

/** Lifecycle state of the backoffice owner's session. */
export type Session = typeof Session.Type;

/** Schema for the lifecycle state of the backoffice owner's session. */
export const Session = UiSchema.TaggedEnum({
  Loading: {},
  SignedOut: { login: Login, ended: Schema.Boolean },
  Denied: {},
  Unavailable: {},
  SigningOut: {},
  SignOutUnconfirmed: {},
  SignedIn: { identity: BackofficeIdentity, form: EmployeeForm },
});

/** Root model for the backoffice web app. */
export type Model = typeof Model.Type;

/** Schema for the root model of the backoffice web app. */
export const Model = Schema.Struct({ session: Session });

/** Creates an empty, unvalidated backoffice login form in the `Idle` request state. */
export const initLogin = (): Login => ({ email: NotValidated({ value: "" }), request: LoginRequest.Idle() });

/** Creates an empty, unvalidated employee creation form in the `Idle` creation state. */
export const initEmployeeForm = (): EmployeeForm => ({
  name: NotValidated({ value: "" }),
  email: NotValidated({ value: "" }),
  creation: Creation.Idle(),
});
