import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as String from "effect/String";

import type { Plan } from "./PlanCheck.ts";
import { type Cell, type Level, type TestRef, levels, notDeployedSince, suites } from "./ProofPlan.ts";
import type { NamedRecord } from "./RunRecord.ts";

export const viewFile = "docs/proof/plan.md";

const statusWord = { scheduled: "scheduled", "not-applicable": "not applicable", "not-run": "not run" } as const;

const escapeCell = (text: string) => String.replaceAll("|", "\\|")(text);

const testLine = (test: TestRef) =>
  `${
    Predicate.hasProperty(test, "title")
      ? `\`${test.file}\`: ${test.title}`
      : `\`${test.file}\`: every test, whose titles are built at run time (${test.builtAtRunTime})`
  }${test.adds === undefined ? "" : ` (beside the proof: ${test.adds})`}`;

const summaryCell = (cell: Cell) =>
  cell.status === "scheduled"
    ? `${cell.tests.length} test${cell.tests.length === 1 ? "" : "s"}${cell.part === undefined ? "" : ", part"}`
    : statusWord[cell.status];

const cellLines = (level: Level, cell: Cell): ReadonlyArray<string> => {
  if (cell.status === "scheduled") {
    const heading =
      cell.part === undefined ? `- **${level}**, scheduled:` : `- **${level}**, scheduled for part: ${cell.part}`;

    return [heading, ...Array.map(cell.tests, (test) => `  - ${testLine(test)}`)];
  }

  const tests = cell.status === "not-run" ? cell.tests : [];

  return [
    `- **${level}**, ${statusWord[cell.status]}: ${cell.reason}`,
    ...Array.map(tests, (test) => `  - would prove it: ${testLine(test)}`),
  ];
};

const counts = (plan: Plan) => {
  const cells = Array.flatMap(Record.values(plan.promises), (promise) =>
    Array.map(levels, (level) => promise.cells[level]),
  );

  const count = (status: Cell["status"]) => Array.filter(cells, (cell) => cell.status === status).length;

  return `${Record.size(plan.promises)} promises and ${cells.length} cells: ${count("scheduled")} scheduled, ${count("not-applicable")} not applicable, ${count("not-run")} not run.`;
};

const recordLines = (records: ReadonlyArray<NamedRecord>) =>
  Array.match(records, {
    onEmpty: () => ["No run record yet, so every deployed cell says not run, and why."],
    onNonEmpty: (found) => [
      "| Record | Commit | Started | Suites | Tests | Outcome |",
      "| --- | --- | --- | --- | --- | --- |",
      ...Array.map(found, ({ name, record }) => {
        const suitesRun = Array.join(
          Array.map(record.runs, (run) => `${run.level} (${run.on.kind})`),
          ", ",
        );

        return `| \`${name}\` | \`${String.slice(0, 10)(record.commit)}\`${record.dirty ? " (dirty)" : ""} | ${DateTime.formatIso(record.startedAt)} | ${suitesRun} | ${record.entries.length} | ${record.outcome} |`;
      }),
    ],
  });

export const renderView = ({
  plan,
  records,
}: {
  readonly plan: Plan;
  readonly records: ReadonlyArray<NamedRecord>;
}) => {
  const covered = Array.filter(Record.toEntries(plan.areas), ([, area]) => area.covered);

  // Until a deployed record exists, the top says so once, where every deployed cell would otherwise say it alone.
  const deployedRan = Array.some(records, ({ record }) => Array.some(record.runs, (run) => run.level === "deployed"));

  const deployedNote = deployedRan
    ? []
    : [`${notDeployedSince} So no deployed cell is scheduled: each says not run, and why.`, ""];

  const uncovered = Array.filter(Record.toEntries(plan.areas), ([, area]) => !area.covered);

  const areaSections = Array.flatMap(covered, ([name, area]) => {
    const inArea = Array.filter(Record.toEntries(plan.promises), ([, promise]) => promise.area === name);

    const rows = Array.map(
      inArea,
      ([id, promise]) =>
        `| [${id}](#${String.toLowerCase(id)}) | ${Array.join(
          Array.map(levels, (level) => summaryCell(promise.cells[level])),
          " | ",
        )} |`,
    );

    const details = Array.flatMap(inArea, ([id, promise]) => [
      "",
      `### ${id}`,
      "",
      escapeCell(promise.title),
      "",
      ...Array.flatMap(levels, (level) => cellLines(level, promise.cells[level])),
    ]);

    return [
      "",
      `## ${area.title}`,
      "",
      `| Promise | ${Array.join(levels, " | ")} |`,
      `| --- | ${Array.join(
        Array.map(levels, () => "---"),
        " | ",
      )} |`,
      ...rows,
      ...details,
    ];
  });

  return `${Array.join(
    [
      "# Proof plan",
      "",
      "Generated from `tools/proof/src/ProofPlan.ts` by `pnpm proof plan write`. Do not edit it by hand: `pnpm check` fails when the two differ.",
      "",
      `It covers ${Array.join(
        Array.map(covered, ([, area]) => area.title),
        ", ",
      )}. It does not cover yet, and holds no promise of: ${Array.join(
        Array.map(uncovered, ([, area]) => area.title),
        "; ",
      )}. Their test files are listed below. Each promise has one cell for each test level: scheduled, naming the tests that prove it there; not applicable, with the reason the level cannot prove it; or not run, with the reason, naming only tests that would prove it. A scheduled cell's tests may prove only part of its promise, and a cell that says so names the part they prove. The check reads titles, not assertions, so read the tests.`,
      "",
      ...deployedNote,
      counts(plan),
      "",
      "## Levels",
      "",
      "| Level | Suite |",
      "| --- | --- |",
      ...Array.map(levels, (level) => `| ${level} | \`${suites[level].suite}\` |`),
      "",
      "## Run records",
      "",
      "`pnpm proof run local --record` writes a record into `docs/proof/runs/`. No person edits one, and `pnpm check` fails on a record that does not decode.",
      "",
      ...recordLines(records),
      "",
      "## Areas not yet in the plan",
      "",
      "Their test files need no cell until the area is covered. Every test file of the repository belongs to exactly one area, so a new test file fails the check until an area names it.",
      "",
      ...Array.map(
        uncovered,
        ([, area]) =>
          `- ${area.title}. Tests: ${Array.join(
            Array.map(area.paths, (path) => `\`${path}\``),
            ", ",
          )}.`,
      ),
      ...areaSections,
    ],
    "\n",
  )}\n`;
};

export const readView = Effect.fn("Proof.readView")(function* ({ root }: { readonly root: string }) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(root, viewFile);
  const exists = yield* fs.exists(file);

  if (!exists) {
    return Option.none<string>();
  }

  const text = yield* fs.readFileString(file);

  return Option.some(text);
});

export const writeView = Effect.fn("Proof.writeView")(function* ({
  root,
  text,
}: {
  readonly root: string;
  readonly text: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(root, viewFile);

  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  yield* fs.writeFileString(file, text);

  return viewFile;
});
