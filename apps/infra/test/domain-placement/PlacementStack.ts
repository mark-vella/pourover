import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

import { cloudflareDomainProviders } from "../../src/providers.ts";
import type PlacementEuWorker from "./eu/worker.ts";
import type PlacementIgnoredEuWorker from "./ignored/worker.ts";
import type PlacementUnrestrictedWorker from "./unrestricted/worker.ts";

export const STACK = "PvPlacement";

export const STAGE = "euprobe";

export type Entry = typeof PlacementEuWorker | typeof PlacementUnrestrictedWorker | typeof PlacementIgnoredEuWorker;

export const placement = (entry: Entry, phase: string) =>
  Alchemy.Stack(
    STACK,
    { providers: cloudflareDomainProviders, state: Alchemy.localState() },
    Effect.gen(function* () {
      const capability = yield* Alchemy.Random("E2Capability");
      const worker = yield* entry;

      yield* worker.bind`E2`({ env: { E2_CAPABILITY: capability.text, E2_PHASE: phase } });

      return { url: worker.url.as<string>(), capability: capability.text, script: worker.workerName };
    }),
  );
