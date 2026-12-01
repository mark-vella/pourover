import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";

import { erasuresLive, serve } from "../model.ts";
import { ListingHolds, type NamespaceCall, recordingEnvironment } from "../probe.ts";

const calls: Array<NamespaceCall> = [];

const holds = new ListingHolds();

export default class ErasureEuWorker extends Cloudflare.Worker<ErasureEuWorker>()(
  "ErasureEu",
  { main: import.meta.url },
  serve(() => calls, holds).pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the fixture Worker is its own runtime entry point.
    Effect.provide(
      erasuresLive(DomainCloudflare.layerDurableObjects({ jurisdiction: "eu" })).pipe(
        Layer.provide(recordingEnvironment(calls, holds)),
      ),
    ),
  ),
) {}
