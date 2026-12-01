import * as Array from "effect/Array";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Console from "effect/Console";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it, vi } from "@effect/vitest";

import { gitLine, runGit } from "../src/Git.ts";
import { holdHeavyRunLock } from "../src/HeavyRunLock.ts";
import {
  DirtyTree,
  HeadUnlogged,
  type Suite,
  SuiteCannotRun,
  SuiteFailed,
  TreeMoved,
  localSuites,
  runLocal,
} from "../src/LocalRun.ts";
import { DockerUnavailable } from "../src/ProofPostgres.ts";
import { findReceipt } from "../src/Receipt.ts";
import { keyOf } from "../src/ReceiptKey.ts";
import { readRecords } from "../src/RunRecord.ts";
import { noPostgres, recordingPostgres } from "./support/fakePostgres.ts";
import { commitFiles, makeRepo, writeFiles } from "./support/gitRepo.ts";
import { isAlive, killGroup } from "./support/processes.ts";

const timings = { staleAfter: Duration.seconds(30), poll: Duration.millis(100) };

const vitestSuite = Effect.fnUntraced(function* (requires: ReadonlyArray<string> = []) {
  const path = yield* Path.Path;
  const vitest = yield* path.fromFileUrl(new URL("../node_modules/.bin/vitest", import.meta.url));

  return {
    name: "fixture suite",
    level: "check",
    runtime: "node",
    command: vitest,
    args: ["run", "--globals", "--dir", "suite"],
    report: "vitest",
    stopWithin: Duration.seconds(5),
    requires,
    setup: "Set the fixture variable.",
  } satisfies Suite;
});

// Vitest keeps its cache under node_modules, which a real checkout ignores too.
const passing = {
  "suite/ok.test.ts": "test('adds', () => { expect(1 + 1).toBe(2); });\n",
  ".gitignore": "node_modules/\n",
};

// Each file waits for the other to start, so the suite passes only when Vitest runs the two side by side. The marks
// go under node_modules, which the fixture ignores, so the tree stays clean.
const meeting = (own: string, other: string) =>
  Array.join(
    [
      "import { existsSync, mkdirSync, writeFileSync } from 'node:fs';",
      "const marks = 'node_modules/.meeting';",
      "test('meets the other file', async () => {",
      "  mkdirSync(marks, { recursive: true });",
      `  writeFileSync(\`\${marks}/${own}\`, '');`,
      "  const until = Date.now() + 10_000;",
      `  while (!existsSync(\`\${marks}/${other}\`) && Date.now() < until) await new Promise((wake) => setTimeout(wake, 50));`,
      `  expect(existsSync(\`\${marks}/${other}\`)).toBe(true);`,
      "}, 20_000);",
      "",
    ],
    "\n",
  );

const meetingFiles = {
  "suite/a.test.ts": meeting("a", "b"),
  "suite/b.test.ts": meeting("b", "a"),
  ".gitignore": "node_modules/\n",
};

// Each file marks itself running, waits a moment and checks the other is not running, so the suite passes only when
// Vitest runs the two one after the other.
const alone = (own: string, other: string) =>
  Array.join(
    [
      "import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';",
      "const marks = 'node_modules/.alone';",
      "test('runs alone', async () => {",
      "  mkdirSync(marks, { recursive: true });",
      `  writeFileSync(\`\${marks}/${own}\`, '');`,
      "  await new Promise((wake) => setTimeout(wake, 500));",
      `  const met = existsSync(\`\${marks}/${other}\`);`,
      `  rmSync(\`\${marks}/${own}\`);`,
      "  expect(met).toBe(false);",
      "});",
      "",
    ],
    "\n",
  );

const aloneFiles = {
  "suite/a.test.ts": alone("a", "b"),
  "suite/b.test.ts": alone("b", "a"),
  ".gitignore": "node_modules/\n",
};

// Sets a variable in this process for the scope, as a caller's shell would hand it to the run.
const withEnvironment = (name: string, value: string) =>
  Effect.acquireRelease(
    Effect.sync(() => vi.stubEnv(name, value)),
    () => Effect.sync(() => vi.unstubAllEnvs()),
  );

const shellSuite = (name: string, script: string, args: ReadonlyArray<string> = []) =>
  ({
    name,
    level: "check",
    runtime: "node",
    command: "sh",
    args: ["-c", script, ...args],
    report: "exit",
    stopWithin: Duration.millis(500),
    requires: [],
    setup: "",
  }) satisfies Suite;

const runIn = Effect.fnUntraced(function* (root: string, suites: ReadonlyArray<Suite>, record = false) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const state = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-lock-" });

  return yield* Effect.scoped(
    runLocal({ root, suites, lockFile: path.join(state, "heavy-run.lock"), timings, record }),
  );
});

const receiptFor = Effect.fnUntraced(function* (root: string, commit: string) {
  const key = yield* keyOf({ root, commit });

  return yield* findReceipt({ root, key });
});

// The real clock and no test services: the lock and the runs wait on real time.
const services = Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto, SecureRandom.layerWebCrypto, noPostgres);

// Runs the suites with a record and returns every line the runner printed to stderr, which it still prints.
const runPrinting = Effect.fnUntraced(function* (root: string, suites: ReadonlyArray<Suite>) {
  const printed: globalThis.Array<string> = [];

  yield* runIn(root, suites, true).pipe(
    Effect.updateService(Console.Console, (current) =>
      Object.assign(Object.create(current), {
        error: (...parts: ReadonlyArray<unknown>) => {
          printed.push(globalThis.String(parts[0]));

          return current.error(...parts);
        },
      }),
    ),
  );

  return Array.flatMap(printed, String.split("\n"));
});

// The fixture Vitest suite run through sh, which then acts on the hook timings file the runner named, as $f.
const sidecarRewritingSuite = Effect.fnUntraced(function* (action: string) {
  const suite = yield* vitestSuite();
  const script = `"$0" "$@"; code=$?; for arg in "$@"; do case "$arg" in --outputFile.hookTimings=*) f="\${arg#*=}"; ${action};; esac; done; exit $code`;

  return { ...suite, command: "sh", args: ["-c", script, suite.command, ...suite.args] } satisfies Suite;
});

// Whether the run still wrote its receipt and a record that decodes, whether the record holds timings, and the reason
// each line about unreadable timings gives.
const untimedOutcome = Effect.fnUntraced(function* (root: string, commit: string, printed: ReadonlyArray<string>) {
  const receipt = yield* receiptFor(root, commit);
  const [found] = yield* readRecords({ root });

  const decoded = Option.filter(Option.fromNullishOr(found), (record) => Result.isSuccess(record.record));

  const reasons = Array.getSomes(
    Array.map(printed, (line) =>
      Option.flatMap(
        String.match(/^proof: fixture suite left no readable hook timings \((.+)\); the record omits them$/u)(line),
        (match) => Option.fromNullishOr(match[1]),
      ),
    ),
  );

  return {
    receipt: Option.isSome(receipt),
    decoded: Option.isSome(decoded),
    fileTimings:
      found !== undefined && Result.isSuccess(found.record) && found.record.success.fileTimings !== undefined,
    reasons,
  };
});

describe("localSuites", () => {
  it("runs pnpm check with Turbo's cache bypassed, so no replayed pass reaches a receipt", () => {
    const check = Array.findFirst(localSuites, (suite) => suite.name === "pnpm check");

    expect(Option.map(check, (suite) => [suite.command, ...suite.args])).toEqual(
      Option.some(["pnpm", "check", "--force"]),
    );
  });
});

describe("runLocal", () => {
  it.layer(services, { excludeTestServices: true })((live) => {
    live.effect(
      "writes a receipt for the commit only after every suite passed",
      () =>
        Effect.gen(function* () {
          const { root, commit } = yield* makeRepo(passing);
          const suite = yield* vitestSuite();

          yield* runIn(root, [suite, suite]);

          const receipt = yield* receiptFor(root, commit);

          // oxlint-disable-next-line effecttsgo/missed-pipeable-opportunity -- the assertion signature narrows receipt.
          assert(Option.isSome(receipt));

          const files = Array.map(receipt.value.suites, (found) =>
            Array.map(found.files, (file) => [file.file, file.tests]),
          );

          expect(receipt.value.commit).toBe(commit);
          expect(files).toEqual([[["suite/ok.test.ts", 1]], [["suite/ok.test.ts", 1]]]);
          expect(receipt.value.stage).toMatch(/^test_[a-z0-9_-]+_[0-9a-f]{8}$/);
        }),
      60_000,
    );

    live.effect(
      "writes a run record that decodes and names each test, and the view that lists it, only when asked",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;

          const { root, commit } = yield* makeRepo({
            ...passing,
            "suite/more.test.ts": "test('multiplies', () => {}); test('divides', () => {});\n",
          });

          const suite = yield* vitestSuite();

          yield* runIn(root, [suite]);

          const unasked = yield* readRecords({ root });

          yield* runIn(root, [suite], true);

          const records = yield* readRecords({ root });
          const view = yield* fs.readFileString(path.join(root, "docs/proof/plan.md"));
          const [found] = records;

          assert(found !== undefined && Result.isSuccess(found.record));

          const record = found.record.success;

          const tests = Array.sort(
            Array.map(record.entries, (entry) => `${entry.level} ${entry.file} ${entry.title} ${entry.status}`),
            Order.String,
          );

          expect({ unasked, count: records.length, commit: record.commit, dirty: record.dirty }).toEqual({
            unasked: [],
            count: 1,
            commit,
            dirty: false,
          });
          expect(Array.map(record.runs, (run) => [run.level, run.on, run.judgedBy])).toEqual([
            ["check", { kind: "local", runtime: "node" }, "test results"],
          ]);
          expect(tests).toEqual([
            "check suite/more.test.ts divides passed",
            "check suite/more.test.ts multiplies passed",
            "check suite/ok.test.ts adds passed",
          ]);
          expect(view).toContain(`| \`${found.name}\` | \`${String.slice(0, 10)(commit)}\` |`);
        }),
      60_000,
    );

    live.effect(
      "records each file's beforeAll, test and afterAll time from Vitest's own task timings, and ranks the slowest files by their whole time",
      () =>
        Effect.gen(function* () {
          // Each step waits its own length, so each measured time must reach it and cannot come from another step.
          // boot's test is the shorter, so only its beforeAll can rank it first.
          const { root } = yield* makeRepo({
            "suite/hooks.test.ts": Array.join(
              [
                "const wait = (ms) => new Promise((wake) => setTimeout(wake, ms));",
                "beforeAll(() => wait(400));",
                "afterAll(() => wait(300));",
                "test('waits', () => wait(200));",
                "",
              ],
              "\n",
            ),
            "suite/boot.test.ts": Array.join(
              [
                "const wait = (ms) => new Promise((wake) => setTimeout(wake, ms));",
                "beforeAll(() => wait(2000));",
                "test('starts', () => {});",
                "",
              ],
              "\n",
            ),
            ".gitignore": "node_modules/\n",
          });

          const suite = yield* vitestSuite();
          const printed = yield* runPrinting(root, [suite]);
          const [found] = yield* readRecords({ root });

          const slowest = Array.getSomes(
            Array.map(printed, (line) =>
              Option.flatMap(
                String.match(/^ {2}\d+\.\d s {2}(suite\/\S+) {2}\(beforeAll \d+\.\d s, tests \d+\.\d s\)$/u)(line),
                (match) => Option.fromNullishOr(match[1]),
              ),
            ),
          );

          assert(found !== undefined && Result.isSuccess(found.record));

          const measured = Function.pipe(
            found.record.success.fileTimings ?? [],
            Array.filter((timing) => timing.file === "suite/hooks.test.ts"),
            Array.map((timing) => ({
              beforeAll: timing.beforeAllMs >= 400 && timing.beforeAllMs < 2_000,
              tests: timing.testMs >= 200 && timing.testMs < 2_000,
              afterAll: timing.afterAllMs >= 300 && timing.afterAllMs < 2_000,
              wall: timing.endTs - timing.startTs >= 900,
            })),
          );

          expect({ measured, slowest }).toEqual({
            measured: [{ beforeAll: true, tests: true, afterAll: true, wall: true }],
            slowest: ["suite/boot.test.ts", "suite/hooks.test.ts"],
          });
        }),
      60_000,
    );

    live.effect(
      "records the run without timings, and says why, when the hook timings do not decode",
      () =>
        Effect.gen(function* () {
          const { root, commit } = yield* makeRepo(passing);
          const suite = yield* sidecarRewritingSuite(`printf 'not json' > "$f"`);
          const printed = yield* runPrinting(root, [suite]);
          const outcome = yield* untimedOutcome(root, commit, printed);

          expect(outcome).toEqual({
            receipt: true,
            decoded: true,
            fileTimings: false,
            reasons: [expect.stringMatching(/JSON/u)],
          });
        }),
      60_000,
    );

    live.effect(
      "records the run without timings, and says why, when the hook timings are missing",
      () =>
        Effect.gen(function* () {
          const { root, commit } = yield* makeRepo(passing);
          const suite = yield* sidecarRewritingSuite(`rm -f "$f"`);
          const printed = yield* runPrinting(root, [suite]);
          const outcome = yield* untimedOutcome(root, commit, printed);

          expect(outcome).toEqual({
            receipt: true,
            decoded: true,
            fileTimings: false,
            reasons: [expect.stringMatching(/NotFound/u)],
          });
        }),
      60_000,
    );

    live.effect(
      "writes no receipt when one test file fails",
      () =>
        Effect.gen(function* () {
          const { root, commit } = yield* makeRepo({
            ...passing,
            "suite/planted.test.ts": "test('planted', () => { expect(1).toBe(2); });\n",
          });

          const suite = yield* vitestSuite();
          const error = yield* Effect.flip(runIn(root, [suite]));
          const receipt = yield* receiptFor(root, commit);

          assert(Schema.is(SuiteFailed)(error));
          expect(error.reason).toContain("planted: failed");
          expect(Option.isNone(receipt)).toBe(true);
        }),
      60_000,
    );

    live.effect(
      "writes no receipt when a suite judged by its exit code fails, as a failing pnpm check does",
      () =>
        Effect.gen(function* () {
          const { root, commit } = yield* makeRepo(passing);
          const suite = yield* vitestSuite();
          const error = yield* Effect.flip(runIn(root, [shellSuite("check", "exit 1"), suite]));
          const receipt = yield* receiptFor(root, commit);

          assert(Schema.is(SuiteFailed)(error));
          expect({ suite: error.suite, reason: error.reason }).toEqual({ suite: "check", reason: "exit 1" });
          expect(Option.isNone(receipt)).toBe(true);
        }),
      60_000,
    );

    live.effect(
      "counts a skipped test as not passed",
      () =>
        Effect.gen(function* () {
          const { root, commit } = yield* makeRepo({
            ...passing,
            "suite/skipped.test.ts": "test.skip('later', () => {});\n",
          });

          const suite = yield* vitestSuite();
          const error = yield* Effect.flip(runIn(root, [suite]));
          const receipt = yield* receiptFor(root, commit);

          assert(Schema.is(SuiteFailed)(error));
          expect(error.reason).toContain("later: skipped");
          expect(Option.isNone(receipt)).toBe(true);
        }),
      60_000,
    );

    live.effect(
      "runs the files of a suite with a width that many at a time, and records the width on its result",
      () =>
        Effect.gen(function* () {
          const { root, commit } = yield* makeRepo(meetingFiles);
          const suite = yield* vitestSuite();

          yield* runIn(root, [{ ...suite, workers: 2 }]);

          const receipt = yield* receiptFor(root, commit);

          const ran = Option.map(receipt, ({ suites }) =>
            Array.map(suites, (found) => [found.workers, found.files.length]),
          );

          expect(ran).toEqual(Option.some([[2, 2]]));
        }),
      60_000,
    );

    live.effect(
      "runs a suite at its own width when the caller's environment sets VITEST_MAX_WORKERS",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const { root, commit } = yield* makeRepo(meetingFiles);
            const suite = yield* vitestSuite();

            yield* withEnvironment("VITEST_MAX_WORKERS", "1");
            yield* runIn(root, [{ ...suite, workers: 2 }]);

            const receipt = yield* receiptFor(root, commit);

            const ran = Option.map(receipt, ({ suites }) =>
              Array.map(suites, (found) => [found.workers, found.files.length]),
            );

            expect(ran).toEqual(Option.some([[2, 2]]));
          }),
        ),
      60_000,
    );

    live.effect(
      "runs the files of a suite of width 1 one after another, and records the width",
      () =>
        Effect.gen(function* () {
          const { root, commit } = yield* makeRepo(aloneFiles);
          const suite = yield* vitestSuite();

          yield* runIn(root, [{ ...suite, workers: 1 }]);

          const receipt = yield* receiptFor(root, commit);

          const ran = Option.map(receipt, ({ suites }) =>
            Array.map(suites, (found) => [found.workers, found.files.length]),
          );

          expect(ran).toEqual(Option.some([[1, 2]]));
        }),
      60_000,
    );

    live.effect("stops before any suite when one cannot run, and writes no receipt", () =>
      Effect.gen(function* () {
        const { root, commit } = yield* makeRepo(passing);
        const ready = yield* vitestSuite();
        const needsServer = yield* vitestSuite(["POUROVER_PROOF_TEST_UNSET_URL"]);
        const error = yield* Effect.flip(runIn(root, [ready, needsServer]));
        const receipt = yield* receiptFor(root, commit);

        assert(Schema.is(SuiteCannotRun)(error));
        expect(error.missing).toEqual(["POUROVER_PROOF_TEST_UNSET_URL"]);
        expect(Option.isNone(receipt)).toBe(true);
      }),
    );

    live.effect("refuses an untracked file that status.showUntrackedFiles hides from git status", () =>
      Effect.gen(function* () {
        const { root } = yield* makeRepo(passing);
        const suite = yield* vitestSuite();

        yield* runGit({ root, args: ["config", "status.showUntrackedFiles", "no"] });
        yield* writeFiles(root, { "suite/untracked.test.ts": "test('x', () => {});\n" });

        const shown = yield* runGit({ root, args: ["status", "--porcelain"] });
        const error = yield* Effect.flip(runIn(root, [suite]));

        assert(Schema.is(DirtyTree)(error));
        expect({ shown, entries: error.entries }).toEqual({ shown: "", entries: "?? suite/untracked.test.ts" });
      }),
    );

    live.effect("refuses a tree with changes that are not committed", () =>
      Effect.gen(function* () {
        const { root } = yield* makeRepo(passing);
        const suite = yield* vitestSuite();

        yield* writeFiles(root, { "suite/untracked.test.ts": "test('x', () => {});\n" });

        const error = yield* Effect.flip(runIn(root, [suite]));

        assert(Schema.is(DirtyTree)(error));
        expect(error.entries).toContain("suite/untracked.test.ts");
      }),
    );

    // HEAD holds a failing suite, and the working copy a passing edit that git status does not show.
    const hidden = [
      ["skip-worktree", ["update-index", "--skip-worktree", "check.sh"]],
      ["assume-unchanged", ["update-index", "--assume-unchanged", "check.sh"]],
    ] as const;

    for (const [flag, args] of hidden) {
      live.effect(`refuses a tree whose ${flag} entry hides an edit from git status, at the start`, () =>
        Effect.gen(function* () {
          const { root, commit } = yield* makeRepo({ "check.sh": "exit 1\n" });

          yield* runGit({ root, args });
          yield* writeFiles(root, { "check.sh": "exit 0\n" });

          const error = yield* Effect.flip(runIn(root, [shellSuite("check", "sh check.sh")]));
          const receipt = yield* receiptFor(root, commit);

          assert(Schema.is(DirtyTree)(error));
          expect({ entries: error.entries, hidden: error.hidden, receipt: Option.isSome(receipt) }).toEqual({
            entries: "",
            hidden: [`${flag} check.sh`],
            receipt: false,
          });
        }),
      );
    }

    live.effect("refuses a sparse checkout, whose entries outside it are skip-worktree", () =>
      Effect.gen(function* () {
        const { root, commit } = yield* makeRepo({ "tests/bad.sh": "exit 1\n", "tests/ok.sh": "exit 0\n" });

        yield* runGit({ root, args: ["sparse-checkout", "set", "--no-cone", "/tests/ok.sh"] });

        const suite = shellSuite("tests", 'for test in tests/*.sh; do sh "$test" || exit 1; done');
        const error = yield* Effect.flip(runIn(root, [suite]));
        const receipt = yield* receiptFor(root, commit);

        assert(Schema.is(DirtyTree)(error));
        expect({ entries: error.entries, hidden: error.hidden, receipt: Option.isSome(receipt) }).toEqual({
          entries: "",
          hidden: ["skip-worktree tests/bad.sh"],
          receipt: false,
        });
      }),
    );

    live.effect("refuses an edit that an fsmonitor answering that nothing changed hides from git status", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, commit } = yield* makeRepo({ "check.sh": "exit 1\n" });
        const state = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-fsmonitor-" });
        const monitor = path.join(state, "fsmonitor");

        // An index entry as new as the index is racily clean, which git checks itself instead of asking the monitor, so
        // the file and its entry are made old first.
        yield* fs.utimes(path.join(root, "check.sh"), 1_000_000_000, 1_000_000_000);
        yield* runGit({ root, args: ["update-index", "--refresh"] });

        // An fsmonitor hook (protocol version 2) that prints its token and no changed path.
        yield* fs.writeFileString(monitor, "#!/bin/sh\nprintf 'token\\0'\n");
        yield* fs.chmod(monitor, 0o755);
        yield* runGit({ root, args: ["config", "core.fsmonitor", monitor] });
        yield* runGit({ root, args: ["update-index", "--fsmonitor"] });
        yield* runGit({ root, args: ["status", "--porcelain"] });
        yield* writeFiles(root, { "check.sh": "exit 0\n" });

        const shown = yield* runGit({ root, args: ["status", "--porcelain"] });
        const error = yield* Effect.flip(runIn(root, [shellSuite("check", "sh check.sh")]));
        const receipt = yield* receiptFor(root, commit);

        assert(Schema.is(DirtyTree)(error));
        expect({ shown, entries: error.entries, receipt: Option.isSome(receipt) }).toEqual({
          shown: "",
          entries: "M check.sh",
          receipt: false,
        });
      }),
    );

    live.effect("refuses an edit inside a submodule whose config tells git status to ignore it", () =>
      Effect.gen(function* () {
        const inner = yield* makeRepo({ "check.sh": "exit 1\n" });
        const { root, commit } = yield* makeRepo({ "run.sh": "sh sub/check.sh\n" });

        yield* runGit({
          root,
          args: ["-c", "protocol.file.allow=always", "submodule", "add", "--quiet", inner.root, "sub"],
        });

        yield* runGit({ root, args: ["commit", "--quiet", "-m", "sub"] });
        yield* runGit({ root, args: ["config", "submodule.sub.ignore", "all"] });

        const head = yield* gitLine({ root, args: ["rev-parse", "HEAD"] });

        yield* writeFiles(root, { "sub/check.sh": "exit 0\n" });

        const shown = yield* runGit({ root, args: ["status", "--porcelain"] });
        const error = yield* Effect.flip(runIn(root, [shellSuite("run", "sh run.sh")]));
        const receipt = yield* receiptFor(root, head);

        assert(Schema.is(DirtyTree)(error));
        expect({ moved: head !== commit, shown, entries: error.entries, receipt: Option.isSome(receipt) }).toEqual({
          moved: true,
          shown: "",
          entries: "M sub",
          receipt: false,
        });
      }),
    );

    live.effect("writes no receipt when a suite hides an edit from git status during the run", () =>
      Effect.gen(function* () {
        const { root, commit } = yield* makeRepo({ "check.sh": "exit 0\n" });
        const hides = shellSuite("hides", "git update-index --skip-worktree check.sh && echo 'exit 1' > check.sh");
        const error = yield* Effect.flip(runIn(root, [hides]));
        const receipt = yield* receiptFor(root, commit);

        assert(Schema.is(TreeMoved)(error));
        expect({ entries: error.entries, hidden: error.hidden, receipt: Option.isSome(receipt) }).toEqual({
          entries: "",
          hidden: ["skip-worktree check.sh"],
          receipt: false,
        });
      }),
    );

    // HEAD holds a failing check.sh and the branch other a passing one. Each suite list runs other's files, or an edit,
    // and leaves HEAD and the tree as they were.
    const returns = [
      [
        "the checkout switches branch and back",
        ["git switch --quiet other", "sh check.sh", "git switch --quiet main"],
        "checkout: moving from other to main",
      ],
      [
        "a stash takes back an edit",
        ["echo 'exit 0' > check.sh", "sh check.sh", "git stash --quiet"],
        "reset: moving to HEAD",
      ],
      [
        "a hard reset moves to other and back",
        ["git reset --quiet --hard other", "sh check.sh", "git reset --quiet --hard main@{1}"],
        "reset: moving to main@{1}",
      ],
      [
        "the branch already checked out is checked out again",
        ["git checkout --quiet main"],
        "checkout: moving from main to main",
      ],
    ] as const;

    for (const [name, scripts, entry] of returns) {
      live.effect(`writes no receipt when ${name} during the run`, () =>
        Effect.gen(function* () {
          const { root, commit } = yield* makeRepo({ "check.sh": "exit 1\n" });

          yield* runGit({ root, args: ["switch", "--quiet", "--create", "other"] });
          yield* commitFiles(root, { "check.sh": "exit 0\n" });
          yield* runGit({ root, args: ["switch", "--quiet", "main"] });

          const suites = Array.map(scripts, (script, index) => shellSuite(`step ${index}`, script));
          const error = yield* Effect.flip(runIn(root, suites));
          const receipt = yield* receiptFor(root, commit);

          assert(Schema.is(TreeMoved)(error));
          expect({
            entry: Array.some(error.reflogAdded, String.endsWith(entry)),
            receipt: Option.isSome(receipt),
          }).toEqual({
            entry: true,
            receipt: false,
          });
        }),
      );
    }

    live.effect("writes no receipt when the checkout switches branch while the run waits for the lock, and back", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, commit } = yield* makeRepo({ "check.sh": "exit 1\n" });
        const state = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-lock-" });
        const lockFile = path.join(state, "heavy-run.lock");
        const waiting = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();

        yield* runGit({ root, args: ["switch", "--quiet", "--create", "other"] });
        yield* commitFiles(root, { "check.sh": "exit 0\n" });
        yield* runGit({ root, args: ["switch", "--quiet", "main"] });

        const holder = yield* Effect.scoped(
          Effect.andThen(
            holdHeavyRunLock({ file: lockFile, root: "holder", commit: "holder", timings }),
            Deferred.await(release),
          ),
        ).pipe(Effect.forkChild);

        const suites = [shellSuite("check", "sh check.sh"), shellSuite("back", "git switch --quiet main")];

        const run = yield* Effect.scoped(runLocal({ root, suites, lockFile, timings, record: false })).pipe(
          Effect.updateService(Console.Console, (current) =>
            Object.assign(Object.create(current), {
              error: (...parts: ReadonlyArray<unknown>) =>
                String.startsWith("proof: waiting for")(globalThis.String(parts[0]))
                  ? Deferred.doneUnsafe(waiting, Effect.void)
                  : current.error(...parts),
            }),
          ),
          Effect.flip,
          Effect.forkChild,
        );

        yield* Deferred.await(waiting);
        yield* runGit({ root, args: ["switch", "--quiet", "other"] });
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(holder);

        const error = yield* Fiber.join(run);
        const receipt = yield* receiptFor(root, commit);

        assert(Schema.is(TreeMoved)(error));
        expect({ entries: error.reflogAdded.length, receipt: Option.isSome(receipt) }).toEqual({
          entries: 2,
          receipt: false,
        });
      }),
    );

    // A commit that a reset left unreachable, which git's expiry prunes from HEAD's reflog with the entries naming it.
    const withUnreachableEntry = Effect.fnUntraced(function* () {
      const { root } = yield* makeRepo({ "check.sh": "exit 0\n" });

      yield* commitFiles(root, { "dropped.txt": "dropped\n" });
      yield* runGit({ root, args: ["reset", "--quiet", "--hard", "HEAD~"] });

      const commit = yield* commitFiles(root, { "kept.txt": "kept\n" });

      return { root, commit };
    });

    const reflogLength = Effect.fnUntraced(function* (root: string) {
      const reflog = yield* runGit({ root, args: ["log", "--walk-reflogs", "--format=%H", "HEAD"] });

      return Array.filter(String.split("\n")(reflog), (line) => line !== "").length;
    });

    const prunes = [
      ["git reflog expire", "git reflog expire --expire-unreachable=now --all"],
      ["git gc", "git -c gc.reflogExpireUnreachable=now gc --quiet"],
    ] as const;

    for (const [name, prune] of prunes) {
      for (const where of ["the run's checkout", "a linked worktree of the clone"] as const) {
        live.effect(
          `writes the receipt when ${name} in ${where} prunes old entries of HEAD's reflog during the run`,
          () =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              const path = yield* Path.Path;
              const { root, commit } = yield* withUnreachableEntry();
              const parent = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-linked-" });
              const linked = path.join(parent, "linked");

              yield* runGit({ root, args: ["worktree", "add", "--quiet", "-b", "linked", linked] });

              const before = yield* reflogLength(root);
              const directory = where === "the run's checkout" ? root : linked;

              const suites = [
                shellSuite("check", "sh check.sh"),
                shellSuite("prune", `cd "$0" && ${prune}`, [directory]),
              ];

              yield* runIn(root, suites);

              const after = yield* reflogLength(root);
              const receipt = yield* receiptFor(root, commit);

              expect({ before, after, receipt: Option.isSome(receipt) }).toEqual({
                before: 4,
                after: 2,
                receipt: true,
              });
            }),
        );
      }
    }

    const blind = [
      ["an expiry takes every entry, the newest included", ["sh check.sh", "git reflog expire --expire=now --all"]],
      [
        "a switch away and back is pruned with every other entry",
        [
          "git switch --quiet --create other",
          "sh check.sh",
          "git switch --quiet main",
          "git reflog expire --expire=now --all",
        ],
      ],
      ["HEAD's reflog is removed", ["sh check.sh", "rm .git/logs/HEAD"]],
    ] as const;

    for (const [name, scripts] of blind) {
      live.effect(`writes no receipt and names the newest entry the run began with when ${name} during the run`, () =>
        Effect.gen(function* () {
          const { root, commit } = yield* makeRepo({ "check.sh": "exit 0\n" });
          const suites = Array.map(scripts, (script, index) => shellSuite(`step ${index}`, script));
          const error = yield* Effect.flip(runIn(root, suites));
          const receipt = yield* receiptFor(root, commit);

          assert(Schema.is(TreeMoved)(error));
          expect({
            newestGone: Option.map(error.newestGone, String.endsWith(` ${commit} commit (initial): change`)),
            receipt: Option.isSome(receipt),
          }).toEqual({ newestGone: Option.some(true), receipt: false });
        }),
      );
    }

    live.effect("refuses to start where HEAD keeps no reflog, which shows a checkout made during the run", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, commit } = yield* makeRepo({ "check.sh": "exit 0\n" });

        yield* runGit({ root, args: ["config", "core.logAllRefUpdates", "false"] });
        yield* fs.remove(path.join(root, ".git", "logs", "HEAD"));

        const error = yield* Effect.flip(runIn(root, [shellSuite("check", "sh check.sh")]));
        const receipt = yield* receiptFor(root, commit);

        assert(Schema.is(HeadUnlogged)(error));
        expect(Option.isNone(receipt)).toBe(true);
      }),
    );

    live.effect(
      "keeps the receipt for a later commit that changes only Markdown",
      () =>
        Effect.gen(function* () {
          const { root } = yield* makeRepo(passing);
          const suite = yield* vitestSuite();

          yield* runIn(root, [suite]);

          const docs = yield* commitFiles(root, { "README.md": "Notes\n" });
          const receipt = yield* receiptFor(root, docs);

          expect(Option.isSome(receipt)).toBe(true);
        }),
      60_000,
    );
    live.effect(
      "writes no receipt when HEAD moves during the run",
      () =>
        Effect.gen(function* () {
          const { root, commit } = yield* makeRepo(passing);
          const suite = yield* vitestSuite();
          const moves = shellSuite("moves HEAD", "git commit --quiet --allow-empty -m moved");
          const error = yield* Effect.flip(runIn(root, [suite, moves]));
          const receipt = yield* receiptFor(root, commit);

          assert(Schema.is(TreeMoved)(error));
          expect(Option.isNone(receipt)).toBe(true);
        }),
      60_000,
    );

    live.effect(
      "stops a suite that ignores SIGTERM within its stop limit when the run is interrupted",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { root } = yield* makeRepo(passing);
          const state = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-stubborn-" });
          const pidFile = path.join(state, "suite.pid");
          const stubborn = shellSuite("stubborn", 'trap "" TERM; echo $$ > "$0"; sleep 120', [pidFile]);
          const run = yield* runIn(root, [stubborn]).pipe(Effect.forkChild);

          const text = yield* fs.readFileString(pidFile).pipe(
            Effect.filterOrFail((found) => String.trim(found) !== ""),
            Effect.retry({ schedule: Schedule.spaced(Duration.millis(50)), times: 400 }),
          );

          const group = Number(String.trim(text));

          yield* Effect.addFinalizer(() => killGroup(group));

          const stopped = yield* Fiber.interrupt(run).pipe(Effect.timeout(Duration.seconds(5)), Effect.option);
          const suiteAlive = yield* isAlive(-group);

          expect({ stopped: Option.isSome(stopped), suiteAlive }).toEqual({ stopped: true, suiteAlive: false });
        }).pipe(Effect.scoped),
      60_000,
    );
    live.effect(
      "stops what a suite started in a process group of its own when the run is interrupted",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { root } = yield* makeRepo(passing);
          const state = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-sidecar-" });
          const pidFile = path.join(state, "sidecar.pid");

          // As Alchemy starts workerd under vitest: a child in its own group, under a parent that dies on SIGTERM.
          const sidecar = [
            'const child = require("child_process").spawn("sleep", ["120"], { detached: true, stdio: "ignore" });',
            'require("fs").writeFileSync(process.argv[1], String(child.pid));',
            "setInterval(() => {}, 60000);",
          ];

          const suite = {
            ...shellSuite("sidecar", ""),
            command: "node",
            args: ["-e", Array.join(sidecar, "\n"), pidFile],
          } satisfies Suite;

          const run = yield* runIn(root, [suite]).pipe(Effect.forkChild);

          const text = yield* fs.readFileString(pidFile).pipe(
            Effect.filterOrFail((found) => String.trim(found) !== ""),
            Effect.retry({ schedule: Schedule.spaced(Duration.millis(50)), times: 400 }),
          );

          const group = Number(String.trim(text));

          yield* Effect.addFinalizer(() => killGroup(group));

          const stopped = yield* Fiber.interrupt(run).pipe(Effect.timeout(Duration.seconds(5)), Effect.option);
          const sidecarAlive = yield* isAlive(-group);

          expect({ stopped: Option.isSome(stopped), sidecarAlive }).toEqual({ stopped: true, sidecarAlive: false });
        }).pipe(Effect.scoped),
      60_000,
    );
  });
});

// Two variables only the stand-in answers, so a developer's own POUROVER_TEST_POSTGRES_URL cannot reach these cases.
const backendUrl = "POUROVER_PROOF_TEST_BACKEND_URL";

const grantsUrl = "POUROVER_PROOF_TEST_GRANTS_URL";

// A suite that needs a database writes the URL it was given, so the test sees which Postgres it ran against.
const needsPostgres = (name: string, variable: string, file: string) =>
  ({ ...shellSuite(name, `echo "$${variable}" >> "$0"`, [file]), requires: [variable] }) satisfies Suite;

const base = Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto, SecureRandom.layerWebCrypto);

describe("runLocal with Postgres", () => {
  it.layer(base, { excludeTestServices: true })((live) => {
    live.effect(
      "starts one Postgres for the variables left unset, hands each suite its URL, and removes it after a passing run",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { root, commit } = yield* makeRepo({ "check.sh": "exit 0\n" });
          const state = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-pg-" });
          const seen = path.join(state, "urls");
          const postgres = yield* recordingPostgres({ docker: "up", variables: [backendUrl, grantsUrl] });

          const suites = [needsPostgres("backend", backendUrl, seen), needsPostgres("grants", grantsUrl, seen)];

          // oxlint-disable-next-line effecttsgo/strict-effect-provide -- each case is its own entry point with its own stand-in Postgres.
          yield* runIn(root, suites).pipe(Effect.provide(postgres.layer));

          const urls = yield* fs.readFileString(seen);
          const events = yield* postgres.events;
          const receipt = yield* receiptFor(root, commit);

          expect({ urls, events, receipt: Option.isSome(receipt) }).toEqual({
            urls: `postgres://fake/${backendUrl}\npostgres://fake/${grantsUrl}\n`,
            events: ["check", `start ${backendUrl},${grantsUrl}`, "removed"],
            receipt: true,
          });
        }),
      60_000,
    );

    live.effect("starts no Postgres when every variable is set, so a server of your own wins", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root } = yield* makeRepo({ "check.sh": "exit 0\n" });
        const state = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-pg-" });
        const postgres = yield* recordingPostgres({ docker: "down", variables: [backendUrl] });
        const own = ConfigProvider.fromUnknown({ [backendUrl]: "postgres://mine/backend_test" });

        yield* runIn(root, [needsPostgres("backend", backendUrl, path.join(state, "urls"))]).pipe(
          // oxlint-disable-next-line effecttsgo/strict-effect-provide -- each case is its own entry point with its own stand-in Postgres.
          Effect.provide(postgres.layer),
          Effect.provideService(ConfigProvider.ConfigProvider, own),
        );

        const events = yield* postgres.events;

        expect(events).toEqual([]);
      }),
    );

    live.effect("stops before the lock and any suite when Docker does not answer, and writes no receipt", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, commit } = yield* makeRepo({ "check.sh": "exit 0\n" });
        const state = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-pg-" });
        const ran = path.join(state, "ran");
        const postgres = yield* recordingPostgres({ docker: "down", variables: [backendUrl] });

        const suites = [
          shellSuite("check", 'echo ran > "$0"', [ran]),
          needsPostgres("backend", backendUrl, path.join(state, "urls")),
        ];

        // oxlint-disable-next-line effecttsgo/strict-effect-provide -- each case is its own entry point with its own stand-in Postgres.
        const error = yield* Effect.flip(runIn(root, suites).pipe(Effect.provide(postgres.layer)));
        const suiteRan = yield* fs.exists(ran);
        const events = yield* postgres.events;
        const receipt = yield* receiptFor(root, commit);

        assert(Schema.is(DockerUnavailable)(error));
        expect({ suiteRan, events, receipt: Option.isSome(receipt) }).toEqual({
          suiteRan: false,
          events: ["check"],
          receipt: false,
        });
      }),
    );

    live.effect("removes the Postgres it started when a suite fails", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root } = yield* makeRepo({ "check.sh": "exit 0\n" });
        const state = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-pg-" });
        const postgres = yield* recordingPostgres({ docker: "up", variables: [backendUrl] });

        const suites = [needsPostgres("backend", backendUrl, path.join(state, "urls")), shellSuite("fails", "exit 1")];

        // oxlint-disable-next-line effecttsgo/strict-effect-provide -- each case is its own entry point with its own stand-in Postgres.
        const error = yield* Effect.flip(runIn(root, suites).pipe(Effect.provide(postgres.layer)));
        const events = yield* postgres.events;

        assert(Schema.is(SuiteFailed)(error));
        expect(events).toEqual(["check", `start ${backendUrl}`, "removed"]);
      }),
    );

    live.effect(
      "removes the Postgres it started when the run is interrupted",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { root } = yield* makeRepo({ "check.sh": "exit 0\n" });
          const state = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-pg-" });
          const pidFile = path.join(state, "suite.pid");
          const postgres = yield* recordingPostgres({ docker: "up", variables: [backendUrl] });

          const sleeper = {
            ...shellSuite("sleeper", 'echo $$ > "$0"; exec sleep 120', [pidFile]),
            requires: [backendUrl],
          } satisfies Suite;

          // oxlint-disable-next-line effecttsgo/strict-effect-provide -- each case is its own entry point with its own stand-in Postgres.
          const run = yield* runIn(root, [sleeper]).pipe(Effect.provide(postgres.layer), Effect.forkChild);

          const text = yield* fs.readFileString(pidFile).pipe(
            Effect.filterOrFail((found) => String.trim(found) !== ""),
            Effect.retry({ schedule: Schedule.spaced(Duration.millis(50)), times: 400 }),
          );

          yield* Effect.addFinalizer(() => killGroup(Number(String.trim(text))));
          yield* Fiber.interrupt(run);

          const events = yield* postgres.events;

          expect(events).toEqual(["check", `start ${backendUrl}`, "removed"]);
        }).pipe(Effect.scoped),
      60_000,
    );
  });
});
