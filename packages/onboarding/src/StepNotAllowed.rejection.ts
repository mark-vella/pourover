import * as Schema from "effect/Schema";

import { Progress, Step } from "./Progress.ts";

export class StepNotAllowed extends Schema.TaggedError<StepNotAllowed, { readonly brand: unique symbol }>()(
  "StepNotAllowed",
  { step: Step, progress: Progress },
  { description: "Returned when `step` cannot be taken from the workflow's current `progress`; nothing is recorded." },
) {}
