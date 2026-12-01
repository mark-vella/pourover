import * as Schema from "effect/Schema";

export class OnboardingForbidden extends Schema.TaggedError<OnboardingForbidden, { readonly brand: unique symbol }>()(
  "OnboardingForbidden",
  {},
  { description: "Returned when the sender is not the client whose workflow the request names; nothing is recorded." },
) {}
