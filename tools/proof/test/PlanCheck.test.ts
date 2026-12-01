import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { GitCommandFailed } from "../src/Git.ts";
import { type Plan, guardedIn, planProblems, recordProblems, staleRows } from "../src/PlanCheck.ts";
import {
  type Cell,
  type ProofPromise,
  besides,
  builtAtRunTime,
  fileGuards,
  notApplicable,
  notRun,
  scheduled,
  scheduledPart,
} from "../src/ProofPlan.ts";
import { type RunRecord, blobsAt } from "../src/RunRecord.ts";
import { commitFiles, makeRepo, writeFiles } from "./support/gitRepo.ts";

const adds = { file: "packages/demo/test/Adds.test.ts", title: "adds two numbers" };

const addsZero = { file: "packages/demo/test/Adds.test.ts", title: "adds zero" };

const deploys = { file: "apps/infra/test/demo.test.ts", title: "deploys the demo" };

// The plan's guards as the runner reads them at a commit (fileGuards in tools/proof/src/ProofPlan.ts).
const planSource = (guarded: ReadonlyArray<string>) =>
  `export const fileGuards = {\n${Array.join(
    Array.map(guarded, (file) => `  "${file}": ["adds"],\n`),
    "",
  )}} satisfies { readonly [file: string]: ReadonlyArray<string> };\n`;

const repository = {
  "tools/proof/src/ProofPlan.ts": planSource(["packages/demo/src/add.ts"]),
  "packages/demo/src/add.ts": "export const add = (a: number, b: number) => a + b;\n",
  "packages/demo/test/Adds.test.ts": 'it("adds two numbers", () => {});\nit("adds zero", () => {});\n',
  "apps/infra/test/demo.test.ts": 'test("deploys the demo", () => {});\n',
  "packages/other/test/Other.test.ts": 'it("is in no covered area", () => {});\n',
  "apps/infra/test/other.test.ts": 'test("belongs to another area", () => {});\n',
};

const elsewhere = notApplicable("The demo has no such suite.");

const promise = (cells: Partial<ProofPromise["cells"]>): ProofPromise => ({
  area: "demo",
  title: "The demo adds",
  cells: {
    check: scheduled(adds, addsZero),
    postgres: elsewhere,
    grants: elsewhere,
    local: elsewhere,
    browser: elsewhere,
    deployed: notRun("Not deployed yet.", deploys),
    ...cells,
  },
});

const planWith = (cells: Partial<ProofPromise["cells"]> = {}): Plan => ({
  promises: { adds: promise(cells) },
  areas: {
    demo: { title: "Demo", covered: true, paths: ["packages/demo/test/", "apps/infra/test/demo.test.ts"] },
    other: { title: "Other", covered: false, paths: ["apps/infra/test/other.test.ts", "packages/other/test/"] },
  },
  fileGuards: { "packages/demo/src/add.ts": ["adds"] },
});

const recordOf = (commit: string, guards: RunRecord["guards"]): RunRecord => {
  const at = DateTime.makeUnsafe("2026-11-18T10:00:00Z");

  return {
    commit,
    dirty: false,
    startedAt: at,
    finishedAt: at,
    runs: [
      {
        level: "deployed",
        suite: "test:deployed",
        on: { kind: "cloudflare", account: "owner" },
        judgedBy: "test results",
        startedAt: at,
        finishedAt: at,
      },
    ],
    entries: [{ level: "deployed", ...deploys, fullName: deploys.title, status: "passed", durationMs: 1 }],
    guards,
    outcome: "passed",
  };
};

const fix = "update the cell in tools/proof/src/ProofPlan.ts.";

describe("planProblems", () => {
  it.layer(NodeServices.layer)((repo) => {
    repo.effect("passes a plan whose every cited test exists and whose area's every test file is cited", () =>
      Effect.gen(function* () {
        const { root } = yield* makeRepo(repository);
        const problems = yield* planProblems({ root, plan: planWith(), records: [] });

        expect(problems).toEqual([]);
      }),
    );

    repo.effect("names the row and the fix when a cited test was renamed", () =>
      Effect.gen(function* () {
        const { root } = yield* makeRepo(repository);

        yield* commitFiles(root, {
          "packages/demo/test/Adds.test.ts": 'it("adds 2 numbers", () => {});\nit("adds zero", () => {});\n',
        });

        const problems = yield* planProblems({ root, plan: planWith(), records: [] });

        expect(problems).toEqual([
          `adds.check: no test titled "adds two numbers" in packages/demo/test/Adds.test.ts. If it was renamed, ${fix}`,
        ]);
      }),
    );

    repo.effect("names a cited file that is gone, and one its level's suite does not run", () =>
      Effect.gen(function* () {
        const { root } = yield* makeRepo(repository);
        const gone = { file: "packages/demo/test/Gone.test.ts", title: "is gone" };
        const plan = planWith({ check: scheduled(adds, addsZero, gone), local: scheduled(adds) });
        const problems = yield* planProblems({ root, plan, records: [] });

        expect(problems).toEqual([
          `adds.check: packages/demo/test/Gone.test.ts does not exist. Update the cell in tools/proof/src/ProofPlan.ts.`,
          "adds.local: packages/demo/test/Adds.test.ts is not a test file that pnpm --filter @pourover/infra test:local runs.",
        ]);
      }),
    );

    repo.effect("fails on a test file in a covered area that no cell cites, and not on one in an uncovered area", () =>
      Effect.gen(function* () {
        const { root } = yield* makeRepo(repository);

        yield* writeFiles(root, {
          "packages/demo/test/More.test.ts": 'it("multiplies", () => {});\n',
          "packages/other/test/More.test.ts": 'it("is new and uncovered", () => {});\n',
        });

        const problems = yield* planProblems({ root, plan: planWith(), records: [] });

        expect(problems).toEqual([
          "packages/demo/test/More.test.ts: a test file of the Demo area that no cell cites. Add its tests to a promise's cell in tools/proof/src/ProofPlan.ts.",
        ]);
      }),
    );

    repo.effect("fails on a cell whose reason is empty or only spaces", () =>
      Effect.gen(function* () {
        const { root } = yield* makeRepo(repository);
        const blank: Cell = { status: "not-applicable", reason: "  " };
        const problems = yield* planProblems({ root, plan: planWith({ browser: blank }), records: [] });

        expect(problems).toEqual([
          'adds.browser: the reason is empty. Say why browser does not prove "The demo adds".',
        ]);
      }),
    );

    repo.effect(
      "fails on an empty part, on a test beside the proof that says nothing, and on a cell whose every test is beside it",
      () =>
        Effect.gen(function* () {
          const { root } = yield* makeRepo(repository);

          const problems = yield* planProblems({
            root,
            plan: planWith({
              check: scheduledPart(" ", adds, besides("it adds zero", addsZero)),
              local: scheduled(besides("it deploys", deploys)),
              deployed: notRun("Not deployed yet.", besides("", deploys)),
            }),
            records: [],
          });

          expect(problems).toEqual([
            'adds.check: the part is empty. Say which part of "The demo adds" its tests prove.',
            'adds.local: every test it cites is beside the proof. Cite a test that proves "The demo adds".',
            "adds.local: apps/infra/test/demo.test.ts is not a test file that pnpm --filter @pourover/infra test:local runs.",
            "adds.deployed: a test cited beside the proof says nothing. Say what apps/infra/test/demo.test.ts adds.",
          ]);
        }),
    );

    repo.effect("fails on a scheduled deployed cell until a run record holds a passing run of its test", () =>
      Effect.gen(function* () {
        const { root, commit } = yield* makeRepo(repository);
        const plan = planWith({ deployed: scheduled(deploys) });
        const without = yield* planProblems({ root, plan, records: [] });
        const record = recordOf(commit, {});
        const withRecord = yield* planProblems({ root, plan, records: [{ name: "a.json", record }] });

        expect({ without, withRecord }).toEqual({
          without: [
            'adds.deployed: "deploys the demo" is scheduled but no run record holds a passing run of it. Mark the cell not run with its reason, or record a run.',
          ],
          withRecord: [],
        });
      }),
    );

    repo.effect("fails on a test file that no area owns, wherever it is, and on a file two areas own", () =>
      Effect.gen(function* () {
        const { root } = yield* makeRepo(repository);

        yield* writeFiles(root, {
          "apps/infra/test/local/new-demo.test.ts": 'test("is new", () => {});\n',
          "apps/backend/test/NewDemo.test.ts": 'it("is new beside the backend tests", () => {});\n',
        });

        const twice: Plan = {
          ...planWith(),
          areas: {
            ...planWith().areas,
            other: {
              title: "Other",
              covered: false,
              paths: ["apps/infra/test/other.test.ts", "packages/other/test/", "packages/demo/test/"],
            },
          },
        };

        const unowned = yield* planProblems({ root, plan: planWith(), records: [] });
        const doubled = yield* planProblems({ root, plan: twice, records: [] });

        expect({ unowned, doubled }).toEqual({
          unowned: [
            "apps/backend/test/NewDemo.test.ts: a test file that no area owns. Add it to one area's paths in tools/proof/src/ProofPlan.ts (areas).",
            "apps/infra/test/local/new-demo.test.ts: a test file that no area owns. Add it to one area's paths in tools/proof/src/ProofPlan.ts (areas).",
          ],
          doubled: [
            "apps/backend/test/NewDemo.test.ts: a test file that no area owns. Add it to one area's paths in tools/proof/src/ProofPlan.ts (areas).",
            "apps/infra/test/local/new-demo.test.ts: a test file that no area owns. Add it to one area's paths in tools/proof/src/ProofPlan.ts (areas).",
            "packages/demo/test/Adds.test.ts: owned by the areas demo and other; a test file belongs to one area.",
          ],
        });
      }),
    );

    repo.effect("fails on a stale area path, an unknown area and a guard that names nothing", () =>
      Effect.gen(function* () {
        const { root } = yield* makeRepo(repository);

        const plan: Plan = {
          promises: { adds: { ...promise({}), area: "elsewhere" } },
          areas: {
            demo: {
              title: "Demo",
              covered: true,
              paths: [
                "packages/demo/test/",
                "apps/infra/test/demo.test.ts",
                "packages/gone/test/",
                "packages/other/test/Other.test.ts",
              ],
            },
            other: { title: "Other", covered: false, paths: ["apps/infra/test/other.test.ts"] },
          },
          fileGuards: { "packages/demo/src/gone.ts": ["adds"], "packages/demo/src/add.ts": ["subtracts"] },
        };

        const problems = yield* planProblems({ root, plan, records: [] });

        expect(problems).toEqual([
          'adds: no area is named "elsewhere".',
          "area demo: packages/gone/test/ names no test file. Remove it from tools/proof/src/ProofPlan.ts.",
          "packages/other/test/Other.test.ts: a test file of the Demo area that no cell cites. Add its tests to a promise's cell in tools/proof/src/ProofPlan.ts.",
          "fileGuards: packages/demo/src/gone.ts does not exist. Update tools/proof/src/ProofPlan.ts.",
          "fileGuards: packages/demo/src/add.ts names subtracts, which is no promise.",
        ]);
      }),
    );

    repo.effect("says a cited file does not parse, rather than that its titles were renamed", () =>
      Effect.gen(function* () {
        const { root } = yield* makeRepo(repository);

        yield* commitFiles(root, {
          "packages/demo/test/Adds.test.ts": 'it("adds two numbers", () => {});\nit("adds zero", () => {\n',
        });

        const problems = yield* planProblems({ root, plan: planWith(), records: [] });

        expect(problems).toHaveLength(1);
        expect(problems[0]).toMatch(
          /^packages\/demo\/test\/Adds\.test\.ts: does not parse \(.+\), so the check cannot read its titles\. Fix the file; the plan is not the cause\.$/,
        );
      }),
    );

    repo.effect("accepts a whole file whose titles are built at run time, and says how to cite one", () =>
      Effect.gen(function* () {
        const { root } = yield* makeRepo(repository);
        const dynamic = "packages/demo/test/Cases.test.ts";

        yield* writeFiles(root, {
          [dynamic]: "for (const n of [1, 2]) {\n  it(`adds ${n}`, () => {});\n}\n",
        });

        const uncited = yield* planProblems({ root, plan: planWith(), records: [] });
        const whole = builtAtRunTime(dynamic, "one case per addend");

        const citedWhole = yield* planProblems({
          root,
          plan: planWith({ check: scheduled(adds, addsZero, whole) }),
          records: [],
        });

        const staticWhole = builtAtRunTime(adds.file, "its titles are in the source");
        const wrongly = yield* planProblems({ root, plan: planWith({ check: scheduled(staticWhole) }), records: [] });

        const blank = builtAtRunTime(dynamic, " ");

        const unexplained = yield* planProblems({
          root,
          plan: planWith({ check: scheduled(adds, addsZero, blank) }),
          records: [],
        });

        expect({ uncited, citedWhole, wrongly, unexplained }).toEqual({
          uncited: [
            "packages/demo/test/Cases.test.ts: a test file of the Demo area that no cell cites. Its 1 test(s) have titles built at run time, so cite it whole with builtAtRunTime(file, reason) in a promise's cell in tools/proof/src/ProofPlan.ts.",
          ],
          citedWhole: [],
          wrongly: [
            "adds.check: packages/demo/test/Adds.test.ts is cited whole as built at run time, but every test in it has its title in the source. Cite its titles in tools/proof/src/ProofPlan.ts.",
            "packages/demo/test/Cases.test.ts: a test file of the Demo area that no cell cites. Its 1 test(s) have titles built at run time, so cite it whole with builtAtRunTime(file, reason) in a promise's cell in tools/proof/src/ProofPlan.ts.",
          ],
          unexplained: [
            "adds.check: packages/demo/test/Cases.test.ts is cited whole, with an empty reason. Say why its titles cannot be cited.",
          ],
        });
      }),
    );
  });
});

describe("recordProblems", () => {
  it.layer(NodeServices.layer)((repo) => {
    repo.effect("passes a clean record of a commit in this history whose blobs are the commit's", () =>
      Effect.gen(function* () {
        const { root, commit } = yield* makeRepo(repository);
        const guards = yield* blobsAt({ root, commit, paths: ["packages/demo/src/add.ts", deploys.file] });

        const problems = yield* recordProblems({
          root,
          records: [{ name: "a.json", record: recordOf(commit, guards) }],
        });

        expect(problems).toEqual([]);
      }),
    );

    repo.effect(
      "refuses a record of a commit outside this history, one recorded dirty, and one whose blobs differ",
      () =>
        Effect.gen(function* () {
          const { root, commit } = yield* makeRepo(repository);
          const guards = yield* blobsAt({ root, commit, paths: ["packages/demo/src/add.ts", deploys.file] });
          const invented = String.repeat(40)("0");

          const problems = yield* recordProblems({
            root,
            records: [
              { name: "invented.json", record: recordOf(invented, {}) },
              { name: "dirty.json", record: { ...recordOf(commit, guards), dirty: true } },
              {
                name: "edited.json",
                record: recordOf(commit, { ...guards, "packages/demo/src/add.ts": String.repeat(40)("a") }),
              },
            ],
          });

          const short = String.slice(0, 10)(commit);

          expect(problems).toEqual([
            "docs/proof/runs/invented.json: its commit 0000000000 is not an ancestor of HEAD, so its run is not of this history. Remove it, or record a run here.",
            "docs/proof/runs/dirty.json: it was recorded on a dirty tree, and a record counts only a clean commit. Remove it.",
            `docs/proof/runs/edited.json: the blob it holds for packages/demo/src/add.ts is not the one at its commit ${short}, so the runner did not write it. Restore it with git, or remove it.`,
          ]);
        }),
    );
  });
});

describe("recordProblems, for what a record must hold", () => {
  it.layer(NodeServices.layer)((repo) => {
    repo.effect(
      "refuses a record of a real commit, clean, that holds no blob for a file it ran or a file the plan guarded there",
      () =>
        Effect.gen(function* () {
          const { root, commit } = yield* makeRepo(repository);
          const ranOnly = yield* blobsAt({ root, commit, paths: [deploys.file] });
          const short = String.slice(0, 10)(commit);

          const problems = yield* recordProblems({
            root,
            records: [
              { name: "empty.json", record: recordOf(commit, {}) },
              { name: "unguarded.json", record: recordOf(commit, ranOnly) },
            ],
          });

          expect(problems).toEqual([
            `docs/proof/runs/empty.json: it holds no blob for packages/demo/src/add.ts, apps/infra/test/demo.test.ts, which the runner writes for every file it ran and every file the plan guarded at its commit ${short}. Remove it, or record a run.`,
            `docs/proof/runs/unguarded.json: it holds no blob for packages/demo/src/add.ts, which the runner writes for every file it ran and every file the plan guarded at its commit ${short}. Remove it, or record a run.`,
          ]);
        }),
    );

    repo.effect(
      "asks for the guards of the plan at the record's commit, so a guard added later keeps an older record, and refuses a commit with no plan",
      () =>
        Effect.gen(function* () {
          const { root, commit } = yield* makeRepo(repository);
          const guards = yield* blobsAt({ root, commit, paths: ["packages/demo/src/add.ts", deploys.file] });

          yield* commitFiles(root, {
            "tools/proof/src/ProofPlan.ts": planSource([
              "packages/demo/src/add.ts",
              "packages/other/test/Other.test.ts",
            ]),
          });

          const later = yield* recordProblems({
            root,
            records: [{ name: "older.json", record: recordOf(commit, guards) }],
          });

          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;

          yield* fs.remove(path.join(root, "tools/proof/src/ProofPlan.ts"));

          const unplanned = yield* commitFiles(root, {});

          const noPlan = yield* recordProblems({
            root,
            records: [{ name: "unplanned.json", record: recordOf(unplanned, guards) }],
          });

          expect({ later, noPlan }).toEqual({
            later: [],
            noPlan: [
              `docs/proof/runs/unplanned.json: its commit ${String.slice(0, 10)(unplanned)} holds no fileGuards in tools/proof/src/ProofPlan.ts that the check can read, so the runner did not write it there. Remove it.`,
            ],
          });
        }),
    );

    repo.effect("refuses a record that ran a file its commit does not hold", () =>
      Effect.gen(function* () {
        const { root, commit } = yield* makeRepo(repository);
        const guards = yield* blobsAt({ root, commit, paths: ["packages/demo/src/add.ts", deploys.file] });
        const invented = { file: "apps/infra/test/invented.test.ts", title: "was never written" };

        const record: RunRecord = {
          ...recordOf(commit, guards),
          entries: [
            ...recordOf(commit, guards).entries,
            { level: "deployed", ...invented, fullName: invented.title, status: "passed", durationMs: 1 },
          ],
        };

        const problems = yield* recordProblems({ root, records: [{ name: "invented.json", record }] });

        expect(problems).toEqual([
          `docs/proof/runs/invented.json: it ran apps/infra/test/invented.test.ts, which its commit ${String.slice(0, 10)(commit)} does not hold, so the runner did not write it. Remove it.`,
        ]);
      }),
    );

    repo.effect("fails, rather than calling the record foreign, when git itself fails", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const notARepository = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-no-repo-" });

        const failure = yield* Effect.flip(
          recordProblems({
            root: notARepository,
            records: [{ name: "a.json", record: recordOf(String.repeat(40)("a"), {}) }],
          }),
        );

        expect(Schema.is(GitCommandFailed)(failure)).toBe(true);
      }),
    );
  });
});

describe("guardedIn", () => {
  it.layer(NodeServices.layer)((repo) => {
    repo.effect("reads every key of the plan's own fileGuards, so a record's commit can be checked against it", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const plan = yield* path.fromFileUrl(new URL("../src/ProofPlan.ts", import.meta.url));
        const source = yield* fs.readFileString(plan);

        expect({
          plan: guardedIn(source),
          built: guardedIn("export const fileGuards = Object.fromEntries([]);\n"),
          spread: guardedIn('export const fileGuards = { ...others, "a.ts": ["adds"] };\n'),
        }).toEqual({ plan: Option.some(Record.keys(fileGuards)), built: Option.none(), spread: Option.none() });
      }),
    );
  });
});

describe("staleRows", () => {
  it.layer(NodeServices.layer)((repo) => {
    repo.effect("names each guarded file that differs from the latest run that passed the row's test", () =>
      Effect.gen(function* () {
        const { root, commit } = yield* makeRepo(repository);
        const paths = ["packages/demo/src/add.ts", deploys.file];
        const guards = yield* blobsAt({ root, commit, paths });
        const records = [{ name: "a.json", record: recordOf(commit, guards) }];
        const before = yield* staleRows({ root, plan: planWith(), records, level: "deployed" });

        yield* writeFiles(root, {
          "packages/demo/src/add.ts": "export const add = (a: number, b: number) => b + a;\n",
        });

        const after = yield* staleRows({ root, plan: planWith(), records, level: "deployed" });
        const seen = `2026-11-18T10:00:00.000Z at ${String.slice(0, 10)(commit)}`;

        expect({ before, after }).toEqual({
          before: [`adds: last passed at deployed on ${seen}; no guarded file changed since`],
          after: [`adds: last passed at deployed on ${seen}; changed since: packages/demo/src/add.ts`],
        });
      }),
    );
  });
});
