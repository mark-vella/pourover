import * as Cloudflare from "@alchemy.run/cloudflare";

import { scenarioWorker } from "../scenarioWorker.ts";

/** The retention world, with the default reminder offsets. */
export default class RetentionScenarioWorker extends Cloudflare.Worker<RetentionScenarioWorker>()(
  "OnboardingRetentionScenarios",
  { main: import.meta.url },
  scenarioWorker("retention"),
) {}
