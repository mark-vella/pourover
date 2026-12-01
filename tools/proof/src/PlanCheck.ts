import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as String from "effect/String";
import * as Oxc from "oxc-parser";

import { type GitCommandFailed, runGit } from "./Git.ts";
import { type Area, type Cell, type Level, type ProofPromise, type TestRef, levels, suites } from "./ProofPlan.ts";
import { type NamedRecord, type RunRecord, blobsAt, pathsToGuard, recordsDirectory } from "./RunRecord.ts";
import { type FileTitles, readTitles } from "./TestTitles.ts";

export type Plan = {
  readonly promises: { readonly [id: string]: ProofPromise };
  readonly areas: { readonly [area: string]: Area };
  readonly fileGuards: { readonly [file: string]: ReadonlyArray<string> };
};

const planFile = "tools/proof/src/ProofPlan.ts";

const isTest = (file: string) =>
  String.endsWith(".test.ts")(file) || String.endsWith(".test.tsx")(file) || String.endsWith(".spec.ts")(file);

const ownsPath = (path: string) => (file: string) =>
  String.endsWith("/")(path) ? String.startsWith(path)(file) : path === file;

const inArea = (area: Area) => (file: string) => Array.some(area.paths, (path) => ownsPath(path)(file));

const cellTests = (cell: Cell): ReadonlyArray<TestRef> => (cell.status === "not-applicable" ? [] : cell.tests);

const titleOf = (test: TestRef) => (Predicate.hasProperty(test, "title") ? Option.some(test.title) : Option.none());

const cellsOf = (plan: Plan) =>
  Array.flatMap(Record.toEntries(plan.promises), ([id, promise]) =>
    Array.map(levels, (level) => ({ id, promise, level, cell: promise.cells[level] })),
  );

const testFiles = Effect.fn("Proof.testFiles")(function* ({ root }: { readonly root: string }) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const listing = yield* runGit({ root, args: ["ls-files", "-z", "--cached", "--others", "--exclude-standard"] });

  const candidates = Function.pipe(
    String.split("\0")(listing),
    Array.filter((file) => file !== "" && !String.startsWith("repos/")(file) && isTest(file)),
    Array.dedupe,
  );

  return yield* Effect.filter(candidates, (file) => fs.exists(path.join(root, file)));
});

const titleProblem = (where: string, title: string, file: string, titles: FileTitles) =>
  `${where}: no test titled "${title}" in ${file}. If it was renamed, update the cell in ${planFile}.${
    titles.dynamic > 0
      ? ` ${titles.dynamic} test(s) in that file have a title built at run time, which the check cannot read.`
      : ""
  }`;

const passedIn = (record: RunRecord, level: Level, test: TestRef) => {
  const title = titleOf(test);
  const inFile = Array.filter(record.entries, (entry) => entry.level === level && entry.file === test.file);

  return Option.match(title, {
    onSome: (named) => Array.some(inFile, (entry) => entry.title === named && entry.status === "passed"),
    onNone: () => Array.isReadonlyArrayNonEmpty(inFile) && Array.every(inFile, (entry) => entry.status === "passed"),
  });
};

// One cited test at one cell, against the titles its file declares.
const testProblems = ({
  where,
  level,
  cell,
  test,
  found,
  records,
}: {
  readonly where: string;
  readonly level: Level;
  readonly cell: Cell;
  readonly test: TestRef;
  readonly found: Option.Option<FileTitles>;
  readonly records: ReadonlyArray<NamedRecord>;
}): ReadonlyArray<string> => {
  if (!suites[level].runs(test.file)) {
    return [`${where}: ${test.file} is not a test file that ${suites[level].suite} runs.`];
  }

  if (Option.isNone(found)) {
    return [`${where}: ${test.file} does not exist. Update the cell in ${planFile}.`];
  }

  if (Array.isReadonlyArrayNonEmpty(found.value.parseErrors)) {
    return [];
  }

  const titled = Option.match(titleOf(test), {
    onSome: (title) =>
      Array.contains(found.value.titles, title) ? [] : [titleProblem(where, title, test.file, found.value)],
    onNone: () => {
      if (Predicate.hasProperty(test, "builtAtRunTime") && String.trim(test.builtAtRunTime) === "") {
        return [`${where}: ${test.file} is cited whole, with an empty reason. Say why its titles cannot be cited.`];
      }

      return found.value.dynamic === 0
        ? [
            `${where}: ${test.file} is cited whole as built at run time, but every test in it has its title in the source. Cite its titles in ${planFile}.`,
          ]
        : [];
    },
  });

  const unrecorded =
    cell.status === "scheduled" &&
    level === "deployed" &&
    !Array.some(records, ({ record }) => passedIn(record, level, test))
      ? [
          `${where}: ${Option.match(titleOf(test), { onSome: (title) => `"${title}"`, onNone: () => test.file })} is scheduled but no run record holds a passing run of it. Mark the cell not run with its reason, or record a run.`,
        ]
      : [];

  return [...titled, ...unrecorded];
};

// Each test file that no area owns, or that two areas own: every test file of the repository belongs to exactly one.
const ownershipProblems = (plan: Plan, files: ReadonlyArray<string>) => {
  const owners = (file: string) =>
    Function.pipe(
      Record.toEntries(plan.areas),
      Array.filter(([, area]) => inArea(area)(file)),
      Array.map(([name]) => name),
    );

  return Array.flatMap(files, (file) => {
    const owned = owners(file);

    if (owned.length > 1) {
      return [`${file}: owned by the areas ${Array.join(owned, " and ")}; a test file belongs to one area.`];
    }

    return Array.isReadonlyArrayEmpty(owned)
      ? [`${file}: a test file that no area owns. Add it to one area's paths in ${planFile} (areas).`]
      : [];
  });
};

// Every way the plan can say something the repository does not hold, one line each, with the fix. Copies the form of
// executor's coverageProblems (executor:e2e/ci-selection.ts:438): collect them all, then fail once.
export const planProblems = Effect.fn("Proof.planProblems")(function* ({
  root,
  plan,
  records,
}: {
  readonly root: string;
  readonly plan: Plan;
  readonly records: ReadonlyArray<NamedRecord>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files = yield* testFiles({ root });
  const cells = cellsOf(plan);
  const coveredAreas = Array.filter(Record.toEntries(plan.areas), ([, area]) => area.covered);

  const cited = Function.pipe(
    Array.flatMap(cells, ({ cell }) => cellTests(cell)),
    Array.map((test) => test.file),
    Array.dedupe,
  );

  const uncited = Function.pipe(
    coveredAreas,
    Array.flatMap(([, area]) => Array.map(Array.filter(files, inArea(area)), (file) => ({ file, area }))),
    Array.filter(({ file }) => !Array.contains(cited, file)),
  );

  const read = yield* Effect.forEach(
    Array.dedupe([
      ...Array.filter(cited, (file) => Array.contains(files, file)),
      ...Array.map(uncited, ({ file }) => file),
    ]),
    (file) => Effect.map(readTitles({ root, file }), (found) => [file, found] as const),
    { concurrency: 1 },
  );

  const titles = Record.fromEntries(read);

  const parseProblems = Array.flatMap(read, ([file, found]) =>
    Option.match(Array.head(found.parseErrors), {
      onNone: () => [],
      onSome: (message) => [
        `${file}: does not parse (${message}), so the check cannot read its titles. Fix the file; the plan is not the cause.`,
      ],
    }),
  );

  const cellProblems = Array.flatMap(cells, ({ id, promise, level, cell }) => {
    const where = `${id}.${level}`;

    const reason =
      cell.status !== "scheduled" && String.trim(cell.reason) === ""
        ? [`${where}: the reason is empty. Say why ${level} does not prove "${promise.title}".`]
        : [];

    const part =
      cell.status === "scheduled" && cell.part !== undefined && String.trim(cell.part) === ""
        ? [`${where}: the part is empty. Say which part of "${promise.title}" its tests prove.`]
        : [];

    const besides = Array.flatMap(cellTests(cell), (test) =>
      test.adds !== undefined && String.trim(test.adds) === ""
        ? [`${where}: a test cited beside the proof says nothing. Say what ${test.file} adds.`]
        : [],
    );

    const noProof =
      cell.status === "scheduled" && Array.every(cell.tests, (test) => test.adds !== undefined)
        ? [`${where}: every test it cites is beside the proof. Cite a test that proves "${promise.title}".`]
        : [];

    const tests = Array.flatMap(cellTests(cell), (test) =>
      testProblems({ where, level, cell, test, found: Record.get(titles, test.file), records }),
    );

    return [...reason, ...part, ...besides, ...noProof, ...tests];
  });

  const areaOfPromise = Array.flatMap(Record.toEntries(plan.promises), ([id, promise]) =>
    Option.match(Record.get(plan.areas, promise.area), {
      onNone: () => [`${id}: no area is named "${promise.area}".`],
      onSome: (found) =>
        found.covered ? [] : [`${id}: the area "${promise.area}" is not covered, so it holds no promise.`],
    }),
  );

  const stalePaths = Array.flatMap(Record.toEntries(plan.areas), ([name, area]) =>
    Function.pipe(
      area.paths,
      Array.filter((areaPath) => !Array.some(files, ownsPath(areaPath))),
      Array.map((areaPath) => `area ${name}: ${areaPath} names no test file. Remove it from ${planFile}.`),
    ),
  );

  const uncitedProblems = Array.map(uncited, ({ file, area }) => {
    const found = Option.getOrUndefined(Record.get(titles, file));
    const allDynamic = found !== undefined && found.dynamic > 0 && Array.isReadonlyArrayEmpty(found.titles);

    return allDynamic
      ? `${file}: a test file of the ${area.title} area that no cell cites. Its ${found.dynamic} test(s) have titles built at run time, so cite it whole with builtAtRunTime(file, reason) in a promise's cell in ${planFile}.`
      : `${file}: a test file of the ${area.title} area that no cell cites. Add its tests to a promise's cell in ${planFile}.`;
  });

  const guardProblems = yield* Effect.filter(Record.keys(plan.fileGuards), (file) =>
    Effect.map(fs.exists(path.join(root, file)), (exists) => !exists),
  );

  const unknownGuards = Array.flatMap(Record.toEntries(plan.fileGuards), ([file, ids]) =>
    Array.map(
      Array.filter(ids, (id) => !Record.has(plan.promises, id)),
      (id) => `fileGuards: ${file} names ${id}, which is no promise.`,
    ),
  );

  return [
    ...parseProblems,
    ...areaOfPromise,
    ...cellProblems,
    ...stalePaths,
    ...uncitedProblems,
    ...ownershipProblems(plan, files),
    ...Array.map(guardProblems, (file) => `fileGuards: ${file} does not exist. Update ${planFile}.`),
    ...unknownGuards,
  ];
});

// Exit 1 is git's own "no": rev-parse --verify --quiet for a commit this repository does not hold, and merge-base
// --is-ancestor for one that is not an ancestor. Any other failure, such as a broken repository, is git's, and fails.
const answeredNo = (error: GitCommandFailed) => (error.exitCode === 1 ? Effect.succeed(false) : Effect.fail(error));

const isAncestor = Effect.fnUntraced(function* (root: string, commit: string) {
  const known = yield* runGit({ root, args: ["rev-parse", "--verify", "--quiet", `${commit}^{commit}`] }).pipe(
    Effect.as(true),
    Effect.catchTag("GitCommandFailed", answeredNo),
  );

  if (!known) {
    return false;
  }

  return yield* runGit({ root, args: ["merge-base", "--is-ancestor", commit, "HEAD"] }).pipe(
    Effect.as(true),
    Effect.catchTag("GitCommandFailed", answeredNo),
  );
});

type Expression = Oxc.Expression;

const unwrapped = (expression: Expression): Expression =>
  expression.type === "TSSatisfiesExpression" ||
  expression.type === "TSAsExpression" ||
  expression.type === "ParenthesizedExpression"
    ? unwrapped(expression.expression)
    : expression;

const keyName = (property: Oxc.ObjectPropertyKind): Option.Option<string> => {
  if (property.type !== "Property" || property.computed) {
    return Option.none();
  }

  if (property.key.type === "Literal" && Predicate.isString(property.key.value)) {
    return Option.some(property.key.value);
  }

  return property.key.type === "Identifier" ? Option.some(property.key.name) : Option.none();
};

// The keys of `export const fileGuards = { … }` in a plan's source, or none when the source does not declare them as a
// literal object with plain keys.
export const guardedIn = (source: string): Option.Option<ReadonlyArray<string>> => {
  const parsed = Oxc.parseSync(planFile, source, { lang: "ts", sourceType: "module" });

  const declared = Array.findFirst(parsed.program.body, (statement) =>
    statement.type === "ExportNamedDeclaration" && statement.declaration?.type === "VariableDeclaration"
      ? Array.findFirst(statement.declaration.declarations, (declarator) =>
          declarator.id.type === "Identifier" && declarator.id.name === "fileGuards" && declarator.init !== null
            ? Option.some(unwrapped(declarator.init))
            : Option.none(),
        )
      : Option.none(),
  );

  return Option.flatMap(declared, (init) =>
    init.type === "ObjectExpression" && Array.isReadonlyArrayEmpty(parsed.errors)
      ? Option.all(Array.map(init.properties, keyName))
      : Option.none(),
  );
};

// The files the plan guarded at a commit: the runner ran there on a clean tree, so these are the guards it wrote. The
// plan file is looked up in the commit's tree, so a commit without one is none, whatever language git speaks.
const guardedAt = Effect.fnUntraced(function* (root: string, commit: string) {
  const listed = yield* blobsAt({ root, commit, paths: [planFile] });
  const blob = Record.get(listed, planFile);

  if (Option.isNone(blob)) {
    return Option.none<ReadonlyArray<string>>();
  }

  const source = yield* runGit({ root, args: ["cat-file", "blob", blob.value] });

  return guardedIn(source);
});

// What the runner guarantees of each record it writes, checked again, since a file in the tree can be typed by hand:
// its commit is in this history, it ran on a clean tree, it holds a blob for every file it ran and every file the plan
// guarded at that commit, and each blob is the one at that commit. Forging one takes a real commit, a test title for
// each entry, and the blob of each of those files read from git; the check stops a mistake, not a forger.
export const recordProblems = Effect.fn("Proof.recordProblems")(function* ({
  root,
  records,
}: {
  readonly root: string;
  readonly records: ReadonlyArray<NamedRecord>;
}) {
  const perRecord = yield* Effect.forEach(
    records,
    ({ name, record }) =>
      Effect.gen(function* () {
        const where = `${recordsDirectory}/${name}`;
        const short = String.slice(0, 10)(record.commit);
        const ancestor = yield* isAncestor(root, record.commit);

        const dirty = record.dirty
          ? [`${where}: it was recorded on a dirty tree, and a record counts only a clean commit. Remove it.`]
          : [];

        if (!ancestor) {
          return [
            ...dirty,
            `${where}: its commit ${short} is not an ancestor of HEAD, so its run is not of this history. Remove it, or record a run here.`,
          ];
        }

        const guarded = yield* guardedAt(root, record.commit);

        if (Option.isNone(guarded)) {
          return [
            ...dirty,
            `${where}: its commit ${short} holds no fileGuards in ${planFile} that the check can read, so the runner did not write it there. Remove it.`,
          ];
        }

        const required = pathsToGuard({ guarded: guarded.value, entries: record.entries });

        const atCommit = yield* blobsAt({
          root,
          commit: record.commit,
          paths: Array.dedupe([...required, ...Record.keys(record.guards)]),
        });

        const ranAbsent = Function.pipe(
          record.entries,
          Array.map((entry) => entry.file),
          Array.dedupe,
          Array.filter((file) => !Record.has(atCommit, file)),
        );

        const missing = Array.filter(
          required,
          (file) => Record.has(atCommit, file) && !Record.has(record.guards, file),
        );

        const differ = Array.filter(
          Record.toEntries(record.guards),
          ([file, blob]) => Option.getOrUndefined(Record.get(atCommit, file)) !== blob,
        );

        const absentProblems = Array.isReadonlyArrayNonEmpty(ranAbsent)
          ? [
              `${where}: it ran ${Array.join(ranAbsent, ", ")}, which its commit ${short} does not hold, so the runner did not write it. Remove it.`,
            ]
          : [];

        const missingProblems = Array.isReadonlyArrayNonEmpty(missing)
          ? [
              `${where}: it holds no blob for ${Array.join(missing, ", ")}, which the runner writes for every file it ran and every file the plan guarded at its commit ${short}. Remove it, or record a run.`,
            ]
          : [];

        const differProblems = Array.isReadonlyArrayNonEmpty(differ)
          ? [
              `${where}: the blob it holds for ${Array.join(
                Array.map(differ, ([file]) => file),
                ", ",
              )} is not the one at its commit ${short}, so the runner did not write it. Restore it with git, or remove it.`,
            ]
          : [];

        return [...dirty, ...absentProblems, ...missingProblems, ...differProblems];
      }),
    { concurrency: 1 },
  );

  return Array.flatten(perRecord);
});

const byStart = Order.mapInput(Order.flip(DateTime.Order), ({ record }: NamedRecord) => record.startedAt);

const blobsNow = Effect.fnUntraced(function* (root: string, paths: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const present = yield* Effect.filter(paths, (file) => fs.exists(path.join(root, file)));

  if (!Array.isReadonlyArrayNonEmpty(present)) {
    return {};
  }

  const output = yield* runGit({ root, args: ["hash-object", "--", ...present] });

  return Record.fromEntries(Array.zip(present, String.split("\n")(String.trim(output))));
});

// For each promise, the latest run record that saw one of its tests at the level pass, and the files it depends on
// that differ from that run: executor reruns a guarded test when its file differs from main
// (executor:e2e/ci-selection.ts:702); a cloud run here is weeks old, so the check compares with the run's own blobs.
export const staleRows = Effect.fn("Proof.staleRows")(function* ({
  root,
  plan,
  records,
  level,
}: {
  readonly root: string;
  readonly plan: Plan;
  readonly records: ReadonlyArray<NamedRecord>;
  readonly level: Level;
}) {
  const newestFirst = Array.sort(records, byStart);

  const seenRows = Array.flatMap(Record.toEntries(plan.promises), ([id, promise]) => {
    const tests = cellTests(promise.cells[level]);

    const seen = Array.findFirst(newestFirst, ({ record }) =>
      Array.some(tests, (test) => passedIn(record, level, test)),
    );

    return Option.match(seen, { onNone: () => [], onSome: ({ record }) => [{ id, record, tests }] });
  });

  return yield* Effect.forEach(
    seenRows,
    ({ id, record, tests }) =>
      Effect.gen(function* () {
        const guarded = Array.dedupe([
          ...Function.pipe(
            Record.toEntries(plan.fileGuards),
            Array.filter(([, ids]) => Array.contains(ids, id)),
            Array.map(([file]) => file),
          ),
          ...Array.map(tests, (test) => test.file),
        ]);

        const now = yield* blobsNow(root, guarded);

        const changed = Array.filter(guarded, (file) => {
          const then = Option.getOrUndefined(Record.get(record.guards, file));

          return then === undefined || then !== Option.getOrUndefined(Record.get(now, file));
        });

        const seenAt = `${DateTime.formatIso(record.startedAt)} at ${String.slice(0, 10)(record.commit)}`;

        return Array.isReadonlyArrayNonEmpty(changed)
          ? `${id}: last passed at ${level} on ${seenAt}; changed since: ${Array.join(changed, ", ")}`
          : `${id}: last passed at ${level} on ${seenAt}; no guarded file changed since`;
      }),
    { concurrency: 1 },
  );
});
