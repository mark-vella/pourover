import * as Cloudflare from "@alchemy.run/cloudflare";

import { scenarioWorker } from "../scenarioWorker.ts";

/** The faults world, with a 12-hour reminder after 2 seconds. */
export default class FaultsScenarioWorker extends Cloudflare.Worker<FaultsScenarioWorker>()(
  "OnboardingRetentionFaultScenarios",
  { main: import.meta.url },
  scenarioWorker("faults"),
) {}
