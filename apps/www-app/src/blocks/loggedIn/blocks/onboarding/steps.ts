import * as Array from "effect/Array";
import { modifyFields } from "foldkit/struct";

import { OnboardingBlock } from "./block.ts";
import { StopReminders } from "./command.ts";
import { ReminderStop } from "./model.ts";

const { makeStep } = OnboardingBlock;

export const requestStop = makeStep((model) => ({
  model: modifyFields(model, { reminderStop: () => ReminderStop.Stopping() }),
  commands: Array.filter(
    [StopReminders({ userId: model.userId })],
    () => !ReminderStop.guards.Stopping(model.reminderStop),
  ),
}));
