import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { resolveConfig } from "vitest/node";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

// A folder whose config loads the share, resolved by Vitest's own loader as `vitest run` there resolves it, with the
// given command-line options. On a 16-core machine a quarter is 4 workers per run (measured on 2026-11-21).
const resolvedWorkers = Effect.fnUntraced(function* (options: { readonly maxWorkers?: number }) {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-worker-share-" });
  const plugin = new URL("../src/workerShare.ts", import.meta.url).href;
  const path = yield* Path.Path;

  yield* fs.writeFileString(
    path.join(root, "vitest.config.ts"),
    `import { workerShare } from "${plugin}";\n\nexport default { plugins: [workerShare()] };\n`,
  );

  const config = yield* Effect.promise(() => resolveConfig({ root, ...options }));

  return config.test.maxWorkers;
});

const cores = navigator.hardwareConcurrency;

describe("workerShare", () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })((live) => {
    live.effect("gives a run a quarter of the cores", () =>
      Effect.gen(function* () {
        const workers = yield* Effect.scoped(resolvedWorkers({}));

        expect(workers).toBe(Math.max(1, Math.round(cores / 4)));
      }),
    );

    live.effect("leaves --maxWorkers to the command line", () =>
      Effect.gen(function* () {
        const workers = yield* Effect.scoped(resolvedWorkers({ maxWorkers: 7 }));

        expect(workers).toBe(7);
      }),
    );
  });
});
