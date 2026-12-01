import * as Layer from "effect/Layer";

import { FocusScreenHeading, SendStep, StartOnboarding, StopReminders } from "./command.ts";
import { subscriptions } from "./subscription.ts";

export const EffectsLayer = Layer.mergeAll(
  StartOnboarding.layer,
  SendStep.layer,
  StopReminders.layer,
  FocusScreenHeading.layer,
  subscriptions.layer,
);
