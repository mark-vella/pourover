import * as Schema from "effect/Schema";
import * as UiSchema from "effect/ui/UiSchema";

import { BackofficeIdentity, EmployeeAccount } from "@pourover/auth/BackofficeRpcs";

/** Failure variants returned when checking the backoffice owner's session. */
export type IdentityProblem = typeof IdentityProblem.Type;

/** Schema for failure variants returned when checking the backoffice owner's session. */
export const IdentityProblem = UiSchema.TaggedEnum({
  SignedOut: {},
  Denied: {},
  Unavailable: {},
});

/** Failure variants returned when requesting a backoffice sign-in magic link. */
export type LoginProblem = typeof LoginProblem.Type;

/** Schema for failure variants returned when requesting a backoffice sign-in magic link. */
export const LoginProblem = UiSchema.TaggedEnum({
  Refused: {},
  Unavailable: {},
});

/** Failure variants returned when creating an employee account from the backoffice. */
export type CreationProblem = typeof CreationProblem.Type;

/** Schema for failure variants returned when creating an employee account from the backoffice. */
export const CreationProblem = UiSchema.TaggedEnum({
  Duplicate: { userId: Schema.String },
  Rejected: {},
  Uncertain: {},
  SignedOut: {},
  Denied: {},
});

/** Message union dispatched to the backoffice root component's `update` function. */
export type Message = typeof Message.Type;

/** Schema for messages dispatched to the backoffice root component's `update` function. */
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
