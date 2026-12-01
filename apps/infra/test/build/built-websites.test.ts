import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, layer } from "@effect/vitest";

import { type BuiltWorker, builtWorkers } from "./BuiltWorkers.ts";
import { betterAuthLeaks, devOnlyPackages, testModules, unnamedCensus } from "./BundleRules.ts";
import { loadPage } from "./loadPage.ts";

// The Vite-built Websites the stack declares, client and Worker, built as the deploy builds them. The Rolldown Workers
// are checked in `test/build/built-workers.test.ts`.
class Websites extends Context.Service<Websites, ReadonlyArray<BuiltWorker>>()(
  "@pourover/infra/test/build/built-websites.test/Websites",
) {}

// The build is bounded inside Effect, below the hook's own timeout, so a slow build is interrupted and its child
// process and temporary folders are released. The live clock is kept, or the bound would never fire.
const built = Layer.effect(Websites, builtWorkers("website", "2 minutes")).pipe(Layer.provideMerge(NodeServices.layer));

layer(built, { timeout: "3 minutes", excludeTestServices: true })("the Websites the stack deploys", (it) => {
  it.effect("names the modules of each one's client and Worker, its client entry included", () =>
    Effect.gen(function* () {
      const websites = yield* Websites;

      const entries = Array.map(websites, ({ worker, modules }) => ({
        worker,
        clientEntry: Array.some(modules, ({ path }) => String.endsWith("/src/entry.ts")(path)),
      }));

      expect(Array.isReadonlyArrayNonEmpty(websites)).toBe(true);
      expect(unnamedCensus(websites)).toEqual([]);
      expect(entries).toEqual(Array.map(websites, ({ worker }) => ({ worker, clientEntry: true })));
    }),
  );

  it.effect(
    "ships no development tool, no package its importer does not declare for runtime, no test module and no Better Auth",
    () =>
      Effect.gen(function* () {
        const websites = yield* Websites;

        expect(devOnlyPackages(websites)).toEqual([]);
        expect(testModules(websites)).toEqual([]);
        expect(betterAuthLeaks(websites)).toEqual([]);
      }),
  );

  it.effect("serves each built page with its entry script and every file the page references", () =>
    Effect.gen(function* () {
      const websites = yield* Websites;
      const sites = Array.getSomes(Array.map(websites, ({ worker, site }) => Option.map(site, (s) => ({ worker, s }))));

      const pages = yield* Effect.forEach(
        sites,
        ({ worker, s }) =>
          Effect.map(loadPage(s), ({ scripts, missing }) => ({ worker, entryScript: scripts.length > 0, missing })),
        { concurrency: 1 },
      );

      expect(Array.map(pages, ({ worker }) => worker)).toEqual(Array.map(websites, ({ worker }) => worker));
      expect(pages).toEqual(Array.map(pages, ({ worker }) => ({ worker, entryScript: true, missing: [] })));
    }),
  );
});
