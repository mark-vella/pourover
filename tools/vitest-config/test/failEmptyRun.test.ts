import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

const noTestRan = "No test ran: every test this run loaded was skipped, so it proves nothing.";

// A folder with two tests and a config that loads the guard, run by the installed Vitest as a package's test script
// runs it. A configured Vitest is what every workspace's `vitest run` and `pnpm --filter <pkg> exec vitest` load.
const runVitest = Effect.fnUntraced(function* (args: ReadonlyArray<string>, tests: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-vitest-config-" });
  const vitest = yield* path.fromFileUrl(new URL("../node_modules/.bin/vitest", import.meta.url));
  const plugin = new URL("../src/failEmptyRun.ts", import.meta.url).href;

  yield* fs.writeFileString(
    path.join(root, "vitest.config.ts"),
    `import { failEmptyRun } from "${plugin}";\n\nexport default { plugins: [failEmptyRun()], test: { globals: true } };\n`,
  );
  yield* fs.writeFileString(path.join(root, "sample.test.ts"), tests);

  const [output, exitCode] = yield* Effect.flatMap(
    spawner.spawn(ChildProcess.make(vitest, ["run", ...args], { cwd: root, env: { NO_COLOR: "1" }, extendEnv: true })),
    (handle) =>
      Effect.all([handle.all.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode], {
        concurrency: "unbounded",
      }),
  );

  return { output, exitCode };
});

const twoTests =
  "test('adds', () => { expect(1 + 1).toBe(2); });\ntest('subtracts', () => { expect(2 - 1).toBe(1); });\n";

describe("failEmptyRun", () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })((live) => {
    live.effect(
      "fails a run whose test-name filter matches no test, and names the filter",
      () =>
        Effect.gen(function* () {
          const { output, exitCode } = yield* Effect.scoped(runVitest(["-t", "no such test"], twoTests));

          expect(exitCode).toBe(1);
          expect(output).toContain(noTestRan);
          expect(output).toContain("The test-name filter was /no such test/.");
        }),
      60_000,
    );

    live.effect(
      "passes a filtered run that runs one test",
      () =>
        Effect.gen(function* () {
          const { output, exitCode } = yield* Effect.scoped(runVitest(["-t", "adds"], twoTests));

          expect(exitCode).toBe(0);
          expect(output).toContain("1 passed | 1 skipped");
          expect(output).not.toContain(noTestRan);
        }),
      60_000,
    );

    live.effect(
      "fails an empty run whatever reporter the command line picks",
      () =>
        Effect.gen(function* () {
          const { output, exitCode } = yield* Effect.scoped(
            runVitest(["-t", "no such test", "--reporter=dot"], twoTests),
          );

          expect(exitCode).toBe(1);
          expect(output).toContain(noTestRan);
        }),
      60_000,
    );

    live.effect(
      "fails a run in which every test is skipped by the code, with no filter",
      () =>
        Effect.gen(function* () {
          const { output, exitCode } = yield* Effect.scoped(runVitest([], "test.skip('later', () => {});\n"));

          expect(exitCode).toBe(1);
          expect(output).toContain(noTestRan);
        }),
      60_000,
    );

    live.effect(
      "lets --passWithNoTests allow an empty run on purpose",
      () =>
        Effect.gen(function* () {
          const { output, exitCode } = yield* Effect.scoped(
            runVitest(["-t", "no such test", "--passWithNoTests"], twoTests),
          );

          expect(exitCode).toBe(0);
          expect(output).not.toContain(noTestRan);
        }),
      60_000,
    );

    live.effect(
      "leaves a failing run failed, without the empty-run line",
      () =>
        Effect.gen(function* () {
          const { output, exitCode } = yield* Effect.scoped(
            runVitest([], "test('planted', () => { expect(1).toBe(2); });\n"),
          );

          expect(exitCode).toBe(1);
          expect(output).not.toContain(noTestRan);
        }),
      60_000,
    );
  });
});
