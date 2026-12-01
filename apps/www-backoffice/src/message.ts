import * as Schema from "effect/Schema";
import { defineMessageUnion } from "foldkit/message";
import { UrlRequest } from "foldkit/navigation";
import { defineTaggedUnion } from "foldkit/schema";
import { Url } from "foldkit/url";

import { BackofficeIdentity, EmployeeAccount } from "@pourover/auth/BackofficeRpcs";

export const IdentityProblem = defineTaggedUnion({
  SignedOut: {},
  Denied: {},
  Unavailable: {},
});

export const LoginProblem = defineTaggedUnion({
  Refused: {},
  Unavailable: {},
});

export const CreationProblem = defineTaggedUnion({
  Duplicate: { userId: Schema.String },
  Rejected: {},
  Uncertain: {},
  SignedOut: {},
  Denied: {},
});

export const Message = defineMessageUnion({
  ClickedLink: { request: UrlRequest },
  ChangedUrl: { url: Url },
  CompletedNavigateInternal: {},
  CompletedLoadExternal: {},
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
