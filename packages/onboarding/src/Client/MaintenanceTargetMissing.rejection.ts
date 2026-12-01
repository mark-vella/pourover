import * as Schema from "effect/Schema";

export class MaintenanceTargetMissing extends Schema.TaggedError<
  MaintenanceTargetMissing,
  { readonly brand: unique symbol }
>()(
  "MaintenanceTargetMissing",
  {},
  {
    description:
      "Returned when the target's workflow is NotStarted, as before onboarding or after a case's erase or a workflow's expiry, so it has no account write to resolve; nothing is recorded.",
  },
) {}
