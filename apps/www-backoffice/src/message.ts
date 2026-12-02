import * as Schema from "effect/Schema";

import * as UiSchema from "@effect/ui/UiSchema";

import { BackofficeIdentity, EmployeeAccount } from "@pourover/auth/BackofficeRpcs";

export const IdentityProblem = UiSchema.TaggedEnum({
  SignedOut: {},
  Denied: {},
  Unavailable: {},
});

export const LoginProblem = UiSchema.TaggedEnum({
  Refused: {},
  Unavailable: {},
});

export const CreationProblem = UiSchema.TaggedEnum({
  Duplicate: { userId: Schema.String },
  Rejected: {},
  Uncertain: {},
  SignedOut: {},
  Denied: {},
});

export const Message = UiSchema.TaggedEnum({
  SucceededLoadIdentity: { identity: BackofficeIdentity },
  FailedLoadIdentity: { problem: IdentityProblem },
  ClickedRetry: {},
  ChangedLoginEmail: { value: Schema.String },
  SubmittedLogin: {},
  SucceededSendMagicLink: { email: Schema.String },
  FailedSendMagicLink: { problem: LoginProblem },
  ChangedEmployeeName: { value: Schema.String },
  ChangedEmployeeEmail: { value: Schema.String },
  SubmittedEmployee: {},
  SucceededCreateEmployee: { email: Schema.String, account: EmployeeAccount },
  FailedCreateEmployee: { email: Schema.String, problem: CreationProblem },
  ClickedSignOut: {},
  SucceededSignOut: {},
  FailedSignOut: {},
});

export type Message = typeof Message.Type;
