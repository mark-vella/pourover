import type * as Redacted from "effect/Redacted";

/** The two bearer credentials every backoffice call carries: the Access assertion and the owner's session cookie. */
export type BackofficeCredentials = {
  readonly accessAssertion: Redacted.Redacted;
  readonly cookie: Redacted.Redacted;
};
