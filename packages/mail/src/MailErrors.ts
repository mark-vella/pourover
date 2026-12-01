import * as Schema from "effect/Schema";

/** Resending the same message cannot succeed. `code` is the provider's failure code. */
export class MailRejected extends Schema.TaggedError<MailRejected, { readonly brand: unique symbol }>()(
  "MailRejected",
  { code: Schema.String },
) {}

/** The same message may be accepted if sent again later. `code` is absent when the provider gave none. */
export class MailUnavailable extends Schema.TaggedError<MailUnavailable, { readonly brand: unique symbol }>()(
  "MailUnavailable",
  { code: Schema.optionalKey(Schema.String) },
) {}
