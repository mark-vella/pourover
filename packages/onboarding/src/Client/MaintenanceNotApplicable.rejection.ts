import * as Schema from "effect/Schema";

export class MaintenanceNotApplicable extends Schema.TaggedError<
  MaintenanceNotApplicable,
  { readonly brand: unique symbol }
>()(
  "MaintenanceNotApplicable",
  {},
  {
    description:
      "Returned when the target's workflow is in any state but NotStarted, Deleted included, and its account write is not the request's attempt awaiting resolution, or that attempt's case has expired; nothing is recorded.",
  },
) {}
