import * as Schema from "effect/Schema";

/**
 * The sender's AccountResolutionAuthority is not `record`, so the command records nothing. A command that can reject
 * cannot be scheduled (@alchemy.run/domain src/Aggregate.ts:314-347), so every resolution command is a direct send
 * carrying its sender's current authority.
 */
export class AccountResolutionDisabled extends Schema.TaggedError<
  AccountResolutionDisabled,
  { readonly brand: unique symbol }
>()(
  "AccountResolutionDisabled",
  {},
  { description: "Returned when the sender carries no account resolution authority of record; nothing is recorded." },
) {}
