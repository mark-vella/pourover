import * as Array from "effect/Array";
import * as String from "effect/String";
import { BaseSequencer, type TestSequencerConstructor, type TestSpecification } from "vitest/node";

// Vitest 5.0.5 orders a run by its results cache when that holds every file: failed files first, then the longest
// last time. Otherwise it orders by size, largest first (BaseSequencer.sort,
// vitest/dist/chunks/index.1TqnEahn.js:7781-7811). The cache lives in Vite's cacheDir under node_modules (ResultsCache,
// dist/chunks/cli-api.De07GUeT.js:5968), so a fresh worktree or a CI runner has none, and a short file that runs long
// starts last, where at a width of two it holds the run's tail. This sequencer leaves a run with a complete cache to
// Vitest. Without one, it starts the files it names first, in the order given, and leaves the others to Vitest. A name
// is a path relative to the project's root; a name no file has is skipped.
export const longestFirst = (first: ReadonlyArray<string>): TestSequencerConstructor =>
  class LongestFirstSequencer extends BaseSequencer {
    override sort(files: globalThis.Array<TestSpecification>): Promise<globalThis.Array<TestSpecification>> {
      const cache = this.ctx.cache;

      if (Array.every(files, (file) => cache.getTestSpecificationResult(file) !== undefined)) {
        return super.sort(files);
      }

      const nameOf = (specification: TestSpecification) => {
        const root = `${specification.project.config.root}/`;

        return String.startsWith(root)(specification.moduleId)
          ? String.slice(root.length)(specification.moduleId)
          : specification.moduleId;
      };

      const named = Array.flatMap(first, (name) => Array.filter(files, (file) => nameOf(file) === name));
      const rest = Array.filter(files, (file) => !Array.contains(first, nameOf(file)));

      return super.sort(rest).then((sorted) => [...named, ...sorted]);
    }
  };
