import * as Layer from "effect/Layer";

import * as Cloudflare from "@alchemy.run/cloudflare";

import { RecordingMailer } from "../ReminderRecorder.ts";
import { composeOnboardingWorker } from "../worker.ts";
import { CaseTimingsFromConfig } from "./CaseTimings.ts";
import { ReminderOffsetsFromConfig } from "./ReminderOffsets.ts";

export const RecordingOnboardingWorker = composeOnboardingWorker(
  import.meta.url,
  RecordingMailer.pipe(Layer.provide(Cloudflare.KV.WriteNamespaceBinding)),
  ReminderOffsetsFromConfig,
  CaseTimingsFromConfig,
);

// @public -- Alchemy's generated Worker entry imports this module's default export.
export default RecordingOnboardingWorker;
