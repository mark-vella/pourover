import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { Generation } from "./Generation.ts";

/** Scheduled reminder stage for an incomplete onboarding workflow. */
export type ReminderStage = typeof ReminderStage.Type;

/** Schema for the scheduled reminder stages of an incomplete onboarding workflow. */
export const ReminderStage = Schema.Literals(["12h", "1w", "1m"]);

/** Event recording that a scheduled onboarding reminder is due for the workflow's active generation. */
export class ReminderDue extends Domain.Event(
  "ReminderDue",
  { stage: ReminderStage, generation: Generation },
  { description: "The reminder of `stage` is due for the workflow of `generation`." },
) {}

/** Command that emits ReminderDue while the targeted generation is still incomplete, unchurned, and has active reminders. */
export class RemindClient extends Domain.Command(
  "RemindClient",
  {
    input: { userId: UserId, stage: ReminderStage, generation: Generation },
    events: [ReminderDue],
  },
  {
    description:
      "Records ReminderDue for `stage` while the workflow of `generation` is still incomplete, not churned, and its reminders are active, and nothing otherwise.",
  },
) {}
