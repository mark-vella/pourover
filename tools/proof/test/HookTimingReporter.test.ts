import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type { TestModule } from "vitest/node";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it, vi } from "@effect/vitest";

import HookTimingReporter from "../src/HookTimingReporter.ts";

// Every line the reporter prints for the scope, through the global console its own runtime writes to.
const consoleErrors = Effect.acquireRelease(
  Effect.sync(() => vi.spyOn(globalThis.console, "error").mockImplementation(() => undefined)),
  (spy) => Effect.sync(() => spy.mockRestore()),
);

describe("HookTimingReporter", () => {
  it.layer(NodeServices.layer)((files) => {
    files.effect("prints a defect in reading Vitest's tasks and still ends the run", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const folder = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-hook-timings-" });
        const file = path.join(folder, "timings.json");
        const spy = yield* consoleErrors;
        const reporter = new HookTimingReporter();

        reporter.onInit({ config: { outputFile: { hookTimings: file } } });

        // A module with no runner task, so reading its timings throws inside the reporter's Effect.
        const broken: TestModule = Object.create(null);

        yield* Effect.promise(() => reporter.onTestRunEnd([broken]));

        const written = yield* fs.exists(file);
        const lines = Array.map(spy.mock.calls, (call) => globalThis.String(call[0]));

        expect({ written, lines }).toEqual({
          written: false,
          lines: [expect.stringMatching(new RegExp(`^proof: hook timings not written to ${file}: TypeError`, "u"))],
        });
      }),
    );
  });
});
