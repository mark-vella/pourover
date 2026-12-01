import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";

import { CountersLive, serve } from "../model.ts";
import { type NamespaceCall, recordingEnvironment } from "../probe.ts";

const calls: Array<NamespaceCall> = [];

const EuLive = CountersLive.pipe(
  Layer.provide(
    Layer.merge(
      DomainCloudflare.layerDurableObjects({ jurisdiction: "eu" }),
      DomainCloudflare.layerDurableObjects({ jurisdiction: "eu" }),
    ),
  ),
);

export default class JurisdictionEuWorker extends Cloudflare.Worker<JurisdictionEuWorker>()(
  "JurisdictionEu",
  { main: import.meta.url },
  serve(() => calls).pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the fixture Worker is its own runtime entry point.
    Effect.provide(EuLive.pipe(Layer.provide(recordingEnvironment(calls, "delegate")))),
  ),
) {}
