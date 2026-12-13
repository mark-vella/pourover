import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { ErasedThrough } from "./AccountCase.ts";

/** Event recording confirmation that an expired case's onboarding history was erased, returning the workflow to NotStarted. */
export class CaseErased extends Domain.Event(
  "CaseErased",
  { at: Schema.DateTimeUtc, through: ErasedThrough },
  { description: "The expired case's erase is confirmed, so the workflow is back to NotStarted." },
) {}

/** Command that confirms history erasure for an expired account case matching the recorded sequence boundary. */
export class ConfirmCaseErased extends Domain.Command(
  "ConfirmCaseErased",
  {
    input: { userId: UserId, through: ErasedThrough },
    events: [CaseErased],
  },
  {
    description:
      "Confirms an expired case's erase: records CaseErased, which returns the workflow to NotStarted, while it is Expired through `through`, and nothing otherwise.",
  },
) {}
