import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, layer } from "@effect/vitest";

import { type BuiltWorker, builtWorkers } from "./BuiltWorkers.ts";
import {
  betterAuthLeaks,
  betterAuthServed,
  betterAuthWorkers,
  devOnlyPackages,
  testModules,
  unnamedCensus,
} from "./BundleRules.ts";

// Every Rolldown Worker the stack declares, bundled as the deploy bundles it. The Websites are checked beside it, in
// `test/build/built-websites.test.ts`.
class ServerWorkers extends Context.Service<ServerWorkers, ReadonlyArray<BuiltWorker>>()(
  "@pourover/infra/test/build/built-workers.test/ServerWorkers",
) {}

// Bounded inside Effect, below the hook's timeout, with the live clock, as in `test/build/built-websites.test.ts`.
const built = Layer.effect(ServerWorkers, builtWorkers("server", "4 minutes")).pipe(Layer.provide(NodeServices.layer));

layer(built, { timeout: "5 minutes", excludeTestServices: true })("the Workers the stack deploys", (it) => {
  it.effect("names the modules of each one's bundle, Better Auth's in the Workers that serve it", () =>
    Effect.gen(function* () {
      const workers = yield* ServerWorkers;

      expect(Array.isReadonlyArrayNonEmpty(workers)).toBe(true);
      expect(unnamedCensus(workers)).toEqual([]);
      expect(betterAuthServed(workers)).toEqual(
        Array.map(betterAuthWorkers, (worker) => ({ worker, betterAuth: true })),
      );
    }),
  );

  it.effect("ships no development tool, no package its importer does not declare for runtime, and no test module", () =>
    Effect.gen(function* () {
      const workers = yield* ServerWorkers;

      expect(devOnlyPackages(workers)).toEqual([]);
      expect(testModules(workers)).toEqual([]);
    }),
  );

  it.effect("bundles Better Auth only into the Workers listed to serve it", () =>
    Effect.gen(function* () {
      const workers = yield* ServerWorkers;

      expect(betterAuthLeaks(workers)).toEqual([]);
    }),
  );
});
