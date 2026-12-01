import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as String from "effect/String";

import * as Test from "@alchemy.run/test/Vitest";

import { scenarios } from "@pourover/backend/test/scenarios/retention/scenarios";

import { cloudflareDomainProviders } from "../../src/providers.ts";
import { destroyUnlessKept } from "../Scenario.ts";
import FaultsScenarioWorker from "./case-retention/faults/worker.ts";
import RetentionScenarioWorker from "./case-retention/retention/worker.ts";
import { fullDriver } from "./fullDriver.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: cloudflareDomainProviders,
  state: Alchemy.localState(),
  dev: true,
});

const Stack = Alchemy.Stack(
  "PouroverRetentionScenarios",
  { providers: cloudflareDomainProviders, state: Alchemy.localState() },
  Effect.gen(function* () {
    const retention = yield* RetentionScenarioWorker;
    const faults = yield* FaultsScenarioWorker;

    return {
      retention: retention.url.as<string>(),
      faults: faults.url.as<string>(),
      workerNames: [retention.workerName.as<string>(), faults.workerName.as<string>()],
    };
  }),
);

/**
 * Removes the Durable Object storage local workerd kept for these Workers, `<worker name>-<class>` under
 * `.alchemy/local` (localStorageDirectory in @alchemy.run/cloudflare src/LocalRuntime.ts). A destroy leaves it, and
 * each deploy names its Workers afresh, so every full run would add a set.
 */
const removeLocalStorage = Effect.fnUntraced(function* (workerNames: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(".alchemy", "local");

  const entries = yield* fs
    .readDirectory(directory)
    .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed([])));

  const owned = Array.filter(entries, (entry) =>
    Array.some(workerNames, (name) => String.startsWith(`${name}-`)(entry)),
  );

  yield* Effect.forEach(owned, (entry) => fs.remove(path.join(directory, entry), { recursive: true }), {
    concurrency: 1,
  });
});

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

/**
 * Destroys the stack, then removes the storage its Workers left. The destroy runs first, so a deploy that failed, and
 * left no outputs to name the Workers by, is still torn down.
 */
const destroyAndRemoveStorage = Effect.fnUntraced(function* <A, E, R>(destroyStack: Effect.Effect<A, E, R>) {
  yield* destroyStack;

  const deployed = yield* Effect.exit(stack);

  if (Exit.isSuccess(deployed)) {
    yield* removeLocalStorage(deployed.value.workerNames);
  }
});

afterAll(destroy(Stack).pipe(destroyAndRemoveStorage, destroyUnlessKept), { timeout: 120_000 });

for (const scenario of scenarios) {
  test(
    scenario.title,
    Effect.flatMap(stack, (urls) =>
      Layer.build(fullDriver(urls[scenario.world]).pipe(Layer.provide(FetchHttpClient.layer))).pipe(
        Effect.flatMap((driver) => Effect.provideContext(scenario.run, driver)),
        Effect.scoped,
      ),
    ),
    // The longest scenario redelivers a failed expiry alert on the callback backoff: about 150 s on workerd.
    { timeout: 180_000 },
  );
}
