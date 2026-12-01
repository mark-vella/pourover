import * as Schema from "effect/Schema";

export class ReauthenticationRequired extends Schema.TaggedError<
  ReauthenticationRequired,
  { readonly brand: unique symbol }
>()(
  "ReauthenticationRequired",
  {},
  {
    description:
      "Returned when the account is not yet deleted and the client's session records no sign-in within the last 10 minutes; nothing is recorded.",
  },
) {}
