import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { Generation } from "./Generation.ts";

export const ReminderStage = Schema.Literals(["12h", "1w", "1m"]);

export type ReminderStage = typeof ReminderStage.Type;

export class ReminderDue extends Domain.Event(
  "ReminderDue",
  { stage: ReminderStage, generation: Generation },
  { description: "The reminder of `stage` is due for the workflow of `generation`." },
) {}

export class RemindClient extends Domain.Command(
  "RemindClient",
  {
    target: UserId,
    input: { stage: ReminderStage, generation: Generation },
    events: [ReminderDue],
  },
  {
    description:
      "Records ReminderDue for `stage` while the workflow of `generation` is still incomplete, not churned, and its reminders are active, and nothing otherwise.",
  },
) {}
