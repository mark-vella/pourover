import * as Array from "effect/Array";
import type { Reporter, TestModule, TestRunEndReason, Vite, Vitest } from "vitest/node";

// Vitest 5.0.5 judges a run by its files, not its tests (`hasFailed`, dist/chunks/cli-api.De07GUeT.js:11804-11807),
// so a `-t` filter that skips every test of every file it loads exits 0. `passWithNoTests` covers only a run that
// finds no file (dist/chunks/index.1TqnEahn.js:8494-8500), which already exits 1 without it.
class EmptyRunReporter implements Reporter {
  private vitest: Vitest | undefined;

  onInit(vitest: Vitest) {
    this.vitest = vitest;
  }

  onTestRunEnd(testModules: ReadonlyArray<TestModule>, _errors: ReadonlyArray<unknown>, reason: TestRunEndReason) {
    const vitest = this.vitest;

    if (vitest === undefined || reason !== "passed" || vitest.config.passWithNoTests) {
      return;
    }

    const ran = Array.some(testModules, (testModule) =>
      Array.some(Array.fromIterable(testModule.children.allTests()), (test) => {
        const { state } = test.result();

        return state === "passed" || state === "failed";
      }),
    );

    if (ran) {
      return;
    }

    const pattern = vitest.config.testNamePattern;

    const check =
      pattern === undefined
        ? " Check the skips in the files it loaded."
        : ` The test-name filter was ${pattern.toString()}. Check it, and the skips in the files it loaded.`;

    vitest.logger.error(
      `No test ran: every test this run loaded was skipped, so it proves nothing.${check} Exiting with code 1.`,
    );
    process.exitCode = 1;
  }
}

// A plugin rather than a `reporters` entry, because a `--reporter` flag replaces the configured reporters, and the
// local gate passes its own. Vitest runs `configureVitest` before it builds the reporters from this list
// (dist/chunks/cli-api.De07GUeT.js:12411, :12445).
export const failEmptyRun = (): Vite.Plugin => ({
  name: "pourover:fail-empty-run",
  configureVitest: ({ vitest }) => {
    const reporters = vitest.config.reporters;

    if (!Array.some(reporters, (reporter) => reporter instanceof EmptyRunReporter)) {
      reporters.push(new EmptyRunReporter());
    }
  },
});
