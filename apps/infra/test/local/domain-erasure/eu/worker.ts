import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";

import * as Model from "../model.ts";
import * as Probe from "../probe.ts";

const calls: Array<Probe.NamespaceCall> = [];

const holds = new Probe.ListingHolds();

/** Local fixture Worker hosting the Erasures model with EU jurisdiction and forever retention. */
export default class ErasureEuWorker extends Cloudflare.Worker<ErasureEuWorker>()(
  "ErasureEu",
  { main: import.meta.url },
  Model.serve(() => calls, holds).pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the fixture Worker is its own runtime entry point.
    Effect.provide(
      Model.erasuresLive(
        // The retention Pourover hosts its model with: receipts and seen markers stay, so `seenThrough` sees every one.
        DomainCloudflare.layerDurableObjects({
          jurisdiction: "eu",
          retention: { receipts: "forever", deliveries: "forever" },
        }),
      ).pipe(Layer.provide(Probe.recordingEnvironment(calls, holds))),
    ),
  ),
) {}
