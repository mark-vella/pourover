import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import { BaseSequencer, type TestSequencer, type TestSpecification, type Vitest, createVitest } from "vitest/node";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { longestFirst } from "../src/longestFirst.ts";

// A folder of three files. big is the largest file, slow the smallest.
const fixture = Effect.fnUntraced(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-longest-first-" });
  const body = (size: number) => `test('runs', () => {});\n// ${String.repeat(size)("x")}\n`;

  yield* fs.makeDirectory(path.join(root, "test/local"), { recursive: true });
  yield* fs.writeFileString(path.join(root, "test/local/big.test.ts"), body(4_000));
  yield* fs.writeFileString(path.join(root, "test/local/mid.test.ts"), body(2_000));
  yield* fs.writeFileString(path.join(root, "test/local/slow.test.ts"), body(10));

  return root;
});

const vitestAt = (root: string, cache: boolean) =>
  Effect.acquireRelease(
    Effect.promise(() => createVitest({ root, config: false, watch: false, cache, include: ["test/**/*.test.ts"] })),
    (vitest) => Effect.promise(() => vitest.close()),
  );

// With its results cache off, as on a fresh worktree or a CI runner, where Vitest has no earlier durations to order by.
const coldVitest = Effect.fnUntraced(function* () {
  const root = yield* fixture();

  return yield* vitestAt(root, false);
});

type CachedResult = { readonly failed: boolean; readonly duration: number; readonly lastRun: number };

// Every file, as Vitest leaves the cache after a run: mid failed, and slow took longest, so Vitest's order differs from
// its order by size.
const everyFile = {
  "test/local/big.test.ts": { failed: false, duration: 1, lastRun: 0 },
  "test/local/mid.test.ts": { failed: true, duration: 5, lastRun: 0 },
  "test/local/slow.test.ts": { failed: false, duration: 50, lastRun: 0 },
} satisfies Record<string, CachedResult>;

// With a results cache that holds `files`, as Vitest leaves it after a run.
const warmVitest = Effect.fnUntraced(function* (files: Record<string, CachedResult>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fixture();
  const first = yield* vitestAt(root, true);
  const resultsFile = path.join(first.viteConfig.cacheDir, "results.json");

  const text = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
    version: 1,
    projects: { "": { files } },
  });

  yield* fs.makeDirectory(first.viteConfig.cacheDir, { recursive: true });
  yield* fs.writeFileString(resultsFile, text);

  return yield* vitestAt(root, true);
});

const names = (specifications: ReadonlyArray<TestSpecification>) =>
  Array.map(specifications, (specification) => Array.last(String.split("/")(specification.moduleId)));

const sortWith = (vitest: Vitest, sequencer: TestSequencer) =>
  Effect.promise(() => vitest.globTestSpecifications()).pipe(
    Effect.flatMap((specifications) => Effect.promise(() => Promise.resolve(sequencer.sort(specifications)))),
    Effect.map(names),
  );

describe("longestFirst", () => {
  it.layer(NodeServices.layer)((files) => {
    files.effect(
      "starts the files it names in its order, then the rest as Vitest orders them, where Vitest alone runs a small slow file last on a cold run",
      () =>
        Effect.gen(function* () {
          const vitest = yield* coldVitest();
          const Sequencer = longestFirst(["test/local/slow.test.ts", "test/local/gone.test.ts"]);

          const base = yield* sortWith(vitest, new BaseSequencer(vitest));
          const ordered = yield* sortWith(vitest, new Sequencer(vitest));

          expect({ base, ordered }).toEqual({
            base: Array.map(["big.test.ts", "mid.test.ts", "slow.test.ts"], Option.some),
            ordered: Array.map(["slow.test.ts", "big.test.ts", "mid.test.ts"], Option.some),
          });
        }),
      30_000,
    );

    files.effect(
      "leaves a run to Vitest when its results cache holds every file, so the file that failed last starts first and a listed file waits its turn",
      () =>
        Effect.gen(function* () {
          const vitest = yield* warmVitest(everyFile);
          const Sequencer = longestFirst(["test/local/big.test.ts"]);

          const ordered = yield* sortWith(vitest, new Sequencer(vitest));

          expect(ordered).toEqual(Array.map(["mid.test.ts", "slow.test.ts", "big.test.ts"], Option.some));
        }),
      30_000,
    );

    files.effect(
      "starts the files it names first when the results cache misses any file, where Vitest alone runs a small listed file last",
      () =>
        Effect.gen(function* () {
          // A cache that holds one file, as after a run of another file alone: Vitest falls back to size for all three.
          const vitest = yield* warmVitest({ "test/local/mid.test.ts": { failed: false, duration: 5, lastRun: 0 } });
          const Sequencer = longestFirst(["test/local/slow.test.ts"]);

          const base = yield* sortWith(vitest, new BaseSequencer(vitest));
          const ordered = yield* sortWith(vitest, new Sequencer(vitest));

          expect({ base, ordered }).toEqual({
            base: Array.map(["big.test.ts", "mid.test.ts", "slow.test.ts"], Option.some),
            ordered: Array.map(["slow.test.ts", "big.test.ts", "mid.test.ts"], Option.some),
          });
        }),
      30_000,
    );
  });
});
