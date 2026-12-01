import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { ErasedThrough } from "./AccountCase.ts";

export class CaseErased extends Domain.Event(
  "CaseErased",
  { at: Schema.DateTimeUtc, through: ErasedThrough },
  { description: "The expired case's erase is confirmed, so the workflow is back to NotStarted." },
) {}

export class ConfirmCaseErased extends Domain.Command(
  "ConfirmCaseErased",
  {
    target: UserId,
    input: { through: ErasedThrough },
    events: [CaseErased],
  },
  {
    description:
      "Confirms an expired case's erase: records CaseErased, which returns the workflow to NotStarted, while it is Expired through `through`, and nothing otherwise.",
  },
) {}
