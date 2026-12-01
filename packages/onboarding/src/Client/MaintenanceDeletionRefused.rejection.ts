import * as Schema from "effect/Schema";

/**
 * The sender carried no MaintenanceDeletionAuthority, so the command records nothing. Being able to reject keeps the
 * command off every schedule (@alchemy.run/domain src/Aggregate.ts:314-347).
 */
export class MaintenanceDeletionRefused extends Schema.TaggedError<
  MaintenanceDeletionRefused,
  { readonly brand: unique symbol }
>()(
  "MaintenanceDeletionRefused",
  {},
  {
    description:
      "Returned when the sender carries no maintenance deletion authority, which only the owner's deletion surface provides; nothing is recorded.",
  },
) {}
