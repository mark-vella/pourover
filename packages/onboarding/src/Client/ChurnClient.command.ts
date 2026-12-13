import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { Generation } from "./Generation.ts";

/** Event recording that an idle incomplete onboarding workflow churned without losing its current step. */
export class Churned extends Domain.Event(
  "Churned",
  { at: Schema.DateTimeUtc },
  { description: "The incomplete workflow churned for lack of activity, keeping the step it left." },
) {}

/** Command that marks an idle workflow churned when it is still incomplete in the targeted generation. */
export class ChurnClient extends Domain.Command(
  "ChurnClient",
  {
    input: { userId: UserId, generation: Generation },
    events: [Churned],
  },
  {
    description:
      "Churns an idle workflow: records Churned while the workflow of `generation` is still incomplete and not yet churned, and nothing otherwise.",
  },
) {}
