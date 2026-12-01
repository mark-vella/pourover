import * as Effect from "effect/Effect";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";

import { placementEntry, placementLive } from "../entry.ts";

export default class PlacementEuWorker extends Cloudflare.Worker<PlacementEuWorker>()(
  "E2Placement",
  { main: import.meta.url },
  placementEntry.pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the fixture Worker is its own runtime entry point.
    Effect.provide(placementLive(DomainCloudflare.layerDurableObjects({ jurisdiction: "eu" }))),
  ),
) {}
