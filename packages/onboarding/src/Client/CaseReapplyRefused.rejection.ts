import * as Schema from "effect/Schema";

/**
 * The sender carried no CaseReapplyAuthority, so the command records nothing. Being able to reject keeps the command
 * off every schedule (@alchemy.run/domain src/Aggregate.ts:314-347): only a direct send from reapply expires a case.
 */
export class CaseReapplyRefused extends Schema.TaggedError<CaseReapplyRefused, { readonly brand: unique symbol }>()(
  "CaseReapplyRefused",
  {},
  {
    description:
      "Returned when the sender carries no case reapply authority, which only the owner's reapply provides; nothing is recorded.",
  },
) {}
