import * as Array from "effect/Array";

import { noManualEffectRuntimeInTests as rule } from "../../pourover/effect-tests.ts";
import { ruleTester } from "../support/rule-tester.ts";

const TEST_FILE = "src/fixture.test.ts";

const EFFECT_RUNNERS = [
  "runCallback",
  "runCallbackWith",
  "runFork",
  "runForkWith",
  "runPromise",
  "runPromiseExit",
  "runPromiseExitWith",
  "runPromiseWith",
  "runSync",
  "runSyncExit",
  "runSyncExitWith",
  "runSyncWith",
] as const;

const STREAM_DRAINS = ["toAsyncIterable", "toAsyncIterableWith", "toReadableStream", "toReadableStreamWith"] as const;

ruleTester.run("no-manual-effect-runtime-in-tests", rule, {
  valid: [
    {
      name: "it.effect returns the Effect",
      filename: TEST_FILE,
      code: `
        import { it } from "@effect/vitest";
        import * as Effect from "effect/Effect";
        it.effect("ok", () => Effect.succeed(1));
      `,
    },
    {
      name: "layer(...) and it.live",
      filename: TEST_FILE,
      code: `
        import { it, layer } from "@effect/vitest";
        import * as Effect from "effect/Effect";
        import * as Layer from "effect/Layer";
        import * as Stream from "effect/Stream";
        layer(Layer.empty)("suite", (it) => {
          it.effect("inside", () => Effect.void);
        });
        it.live("stream", () => Stream.runCollect(Stream.make(1)));
      `,
    },
    {
      name: "entrypoints outside tests may run Effects",
      filename: "src/main.ts",
      code: `
        import * as Effect from "effect/Effect";
        import * as Layer from "effect/Layer";
        import * as ManagedRuntime from "effect/ManagedRuntime";
        export const runtime = ManagedRuntime.make(Layer.empty);
        export const main = () => Effect.runPromise(Effect.void);
      `,
    },
    {
      name: "type-only references are not runs",
      filename: TEST_FILE,
      code: `
        import type * as ManagedRuntime from "effect/ManagedRuntime";
        import type { runPromise } from "effect/Effect";
        import * as Effect from "effect/Effect";
        type Runtime = ManagedRuntime.ManagedRuntime<never, never>;
        type Run = typeof Effect.runPromise;
        type Named = typeof runPromise;
        export type { Named, Run, Runtime };
      `,
    },
    {
      name: "Effect-returning variants and unrelated members",
      filename: TEST_FILE,
      code: `
        import * as Effect from "effect/Effect";
        import * as Layer from "effect/Layer";
        import * as ManagedRuntime from "effect/ManagedRuntime";
        import * as Stream from "effect/Stream";
        import { make } from "effect/Layer";
        export const a = Stream.toReadableStreamEffect(Stream.make(1));
        export const b = ManagedRuntime.isManagedRuntime(Effect.void);
        export const c = Layer.launch(Layer.empty);
        export const d = make;
        export const e = new Map().delete("k");
      `,
    },
    {
      name: "filePatterns option replaces the default scope",
      filename: TEST_FILE,
      options: [{ filePatterns: [String.raw`\.check\.ts$`] }],
      code: `
        import * as Effect from "effect/Effect";
        Effect.runPromise(Effect.void);
      `,
    },
  ],
  invalid: [
    ...Array.map(EFFECT_RUNNERS, (method) => ({
      name: `namespace import: Effect.${method}`,
      filename: TEST_FILE,
      code: `
        import * as Effect from "effect/Effect";
        Effect.${method}(Effect.void);
      `,
      errors: [{ messageId: "runner", data: { name: `Effect.${method}` }, line: 3 }],
    })),
    {
      name: "barrel named import with alias",
      filename: TEST_FILE,
      code: `
        import { Effect as E } from "effect";
        E.runSync(E.void);
      `,
      errors: [{ messageId: "runner", data: { name: "E.runSync" } }],
    },
    {
      name: "barrel namespace import",
      filename: TEST_FILE,
      code: `
        import * as Fx from "effect";
        Fx.Effect.runPromise(Fx.Effect.void);
      `,
      errors: [{ messageId: "runner", data: { name: "Fx.Effect.runPromise" } }],
    },
    {
      name: "named and aliased runner imports",
      filename: TEST_FILE,
      code: `
        import { runPromise, runSync as rs } from "effect/Effect";
        runPromise(rs);
      `,
      errors: [
        { messageId: "runnerImport", data: { name: "runPromise" } },
        { messageId: "runnerImport", data: { name: "runSync" } },
      ],
    },
    {
      name: "runner passed by reference to pipe",
      filename: TEST_FILE,
      code: `
        import * as Effect from "effect/Effect";
        export const p = Effect.void.pipe(Effect.runPromise);
      `,
      errors: [{ messageId: "runner", data: { name: "Effect.runPromise" } }],
    },
    {
      name: "computed, template, optional and asserted access",
      filename: TEST_FILE,
      code: `
        import * as Effect from "effect/Effect";
        Effect["runFork"](Effect.void);
        Effect[\`runSync\`](Effect.void);
        Effect?.runCallback(Effect.void);
        (Effect as any).runPromise(Effect.void);
      `,
      errors: [
        { messageId: "runner", line: 3 },
        { messageId: "runner", line: 4 },
        { messageId: "runner", line: 5 },
        { messageId: "runner", line: 6 },
      ],
    },
    {
      name: "destructured runners",
      filename: TEST_FILE,
      code: `
        import * as Effect from "effect/Effect";
        const { runSyncExit } = Effect;
        export const use = ({ runPromise }: typeof Effect) => runPromise;
        export { runSyncExit };
      `,
      errors: [
        { messageId: "runner", data: { name: "runSyncExit" } },
        { messageId: "runner", data: { name: "runPromise" } },
      ],
    },
    {
      name: "runtime instance methods on any receiver",
      filename: TEST_FILE,
      code: `
        import * as Effect from "effect/Effect";
        import { runtime } from "./runtime.ts";
        await runtime.runPromise(Effect.void);
        runtime.runFork(Effect.void);
      `,
      errors: [
        { messageId: "runner", data: { name: "runtime.runPromise" } },
        { messageId: "runner", data: { name: "runtime.runFork" } },
      ],
    },
    {
      name: "ManagedRuntime.make through every import shape",
      filename: TEST_FILE,
      code: `
        import * as Fx from "effect";
        import { ManagedRuntime as MR } from "effect";
        import * as ManagedRuntime from "effect/ManagedRuntime";
        import { make } from "effect/ManagedRuntime";
        import * as Layer from "effect/Layer";
        ManagedRuntime.make(Layer.empty);
        MR.make(Layer.empty);
        Fx.ManagedRuntime.make(Layer.empty);
        const Local = ManagedRuntime;
        Local.make(Layer.empty);
        const { make: mk } = ManagedRuntime;
        export { make, mk };
      `,
      errors: [
        { messageId: "runtime", data: { name: "ManagedRuntime.make" }, line: 5 },
        { messageId: "runtime", data: { name: "ManagedRuntime.make" }, line: 7 },
        { messageId: "runtime", data: { name: "MR.make" }, line: 8 },
        { messageId: "runtime", data: { name: "Fx.ManagedRuntime.make" }, line: 9 },
        { messageId: "runtime", data: { name: "Local.make" }, line: 11 },
        { messageId: "runtime", data: { name: "make" }, line: 12 },
      ],
    },
    ...Array.map(STREAM_DRAINS, (method) => ({
      name: `Stream.${method}`,
      filename: TEST_FILE,
      code: `
        import * as Stream from "effect/Stream";
        Stream.${method}(Stream.make(1));
      `,
      errors: [{ messageId: "stream", data: { name: `Stream.${method}` } }],
    })),
    {
      name: "named Stream drain import",
      filename: TEST_FILE,
      code: `import { toAsyncIterable } from "effect/Stream";`,
      errors: [{ messageId: "stream", data: { name: "Stream.toAsyncIterable" } }],
    },
    {
      name: "platform runMain and Runtime.makeRunMain",
      filename: TEST_FILE,
      code: `
        import { NodeRuntime } from "@effect/platform-node";
        import * as Runtime from "effect/Runtime";
        import * as Effect from "effect/Effect";
        NodeRuntime.runMain(Effect.void);
        Runtime.makeRunMain(() => {});
      `,
      errors: [
        { messageId: "runner", data: { name: "NodeRuntime.runMain" } },
        { messageId: "runner", data: { name: "Runtime.makeRunMain" } },
      ],
    },
    ...Array.map(
      ["src/a.spec.tsx", "src/a.test.mts", "test/helpers.ts", "src/__tests__/helpers.ts", "tests/setup.cts"],
      (filename) => ({
        name: `default scope covers ${filename}`,
        filename,
        code: `
          import * as Effect from "effect/Effect";
          export const run = () => Effect.runPromise(Effect.void);
        `,
        errors: [{ messageId: "runner" }],
      }),
    ),
    {
      name: "filePatterns option extends scope to custom helpers",
      filename: "src/testing/harness.ts",
      options: [{ filePatterns: [String.raw`(?:^|/)testing/`] }],
      code: `
        import * as Effect from "effect/Effect";
        export const run = () => Effect.runPromise(Effect.void);
      `,
      errors: [{ messageId: "runner" }],
    },
  ],
});
