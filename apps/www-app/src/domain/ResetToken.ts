import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

const RESET_TOKEN_LABEL = "reset token";

/** The token of a mailed reset link. Redacted, so a Command's span or a log line shows only its label. */
export const ResetToken = Schema.Redacted(Schema.String, { label: RESET_TOKEN_LABEL });

export type ResetToken = typeof ResetToken.Type;

export const redactResetToken = (value: string): ResetToken => Redacted.make(value, { label: RESET_TOKEN_LABEL });
