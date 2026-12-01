import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { type TestModule, experimental_getRunnerTask } from "vitest/node";

import * as NodeServices from "@effect/platform-node/NodeServices";

import { FileTimingsJson, fileTimingOf, outputKey } from "./FileTiming.ts";

// The reporter reads its file from Vitest's outputFile under outputKey (FileTiming.ts). Without one it writes nothing,
// so it never adds to the human-readable output. Context is what onInit reads of Vitest's resolved config; Vitest
// itself passes the whole instance.
type Context = { readonly config: { readonly outputFile?: string | Readonly<Record<string, string>> | undefined } };

const outputFileOf = ({ config }: Context): Option.Option<string> =>
  Predicate.isString(config.outputFile) ? Option.none() : Option.fromNullishOr(config.outputFile?.[outputKey]);

const writeTimings = Effect.fnUntraced(function* (file: string, modules: ReadonlyArray<TestModule>) {
  const fs = yield* FileSystem.FileSystem;
  const timings = Array.getSomes(Array.map(modules, (module) => fileTimingOf(experimental_getRunnerTask(module))));
  const text = yield* Schema.encodeEffect(FileTimingsJson)(timings);

  yield* fs.writeFileString(file, `${text}\n`);
});

// Loaded by Vitest from its path, as `--reporter=<path to this file>`, which takes the module's default export
// (loadCustomReporterModule, vitest/dist/chunks/cli-api.De07GUeT.js:9891-9900 at 5.0.5). It writes one
// FileTimingRecord for each test file that ran, when the run ends. A failed write, or a defect in reading Vitest's
// tasks, is printed and does not fail the run: the timings are telemetry, and the runner records a run without them
// (readTimings in LocalRun.ts).
export default class HookTimingReporter {
  #output: Option.Option<string> = Option.none();

  onInit(vitest: Context): void {
    this.#output = outputFileOf(vitest);
  }

  onTestRunEnd(modules: ReadonlyArray<TestModule>): Promise<void> {
    return Option.match(this.#output, {
      onNone: () => Promise.resolve(),
      onSome: (file) =>
        writeTimings(file, modules).pipe(
          Effect.catchCause((cause) =>
            Console.error(`proof: hook timings not written to ${file}: ${Cause.pretty(cause)}`),
          ),
          Effect.provide(NodeServices.layer),
          Effect.runPromise,
        ),
    });
  }
}
