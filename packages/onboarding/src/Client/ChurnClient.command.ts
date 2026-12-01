import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { Generation } from "./Generation.ts";

export class Churned extends Domain.Event(
  "Churned",
  { at: Schema.DateTimeUtc },
  { description: "The incomplete workflow churned for lack of activity, keeping the step it left." },
) {}

export class ChurnClient extends Domain.Command(
  "ChurnClient",
  {
    target: UserId,
    input: { generation: Generation },
    events: [Churned],
  },
  {
    description:
      "Churns an idle workflow: records Churned while the workflow of `generation` is still incomplete and not yet churned, and nothing otherwise.",
  },
) {}
