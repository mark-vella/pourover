import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

const PASSWORD_LABEL = "password";

/** Better Auth's shortest password (`minPasswordLength`, 8 by default), which the auth Worker keeps. */
export const MINIMUM_PASSWORD_LENGTH = 8;

export const Password = Schema.Redacted(Schema.String, { label: PASSWORD_LABEL });

export type Password = typeof Password.Type;

export const redactPassword = (value: string): Password => Redacted.make(value, { label: PASSWORD_LABEL });
