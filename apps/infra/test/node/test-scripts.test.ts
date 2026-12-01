import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as Vitest from "vitest/node";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { type Level, suites } from "@pourover/proof/ProofPlan";

import { runtimeImports } from "../build/runtimeImports.ts";

// The scripts that run this package's Vitest files, each with the proof plan's level for it. test:browser has none:
// the plan's browser level is the Playwright files its one Vitest file starts.
const scripts = {
  test: "check",
  "test:local": "local",
  "test:grants-local": "grants",
  "test:browser": undefined,
  "test:deployed": "deployed",
  // The full mode of the shared scenarios, run by hand on local workerd (apps/backend/test/scenarios/ScenarioDriver.ts).
  "test:scenarios:full": undefined,
} satisfies globalThis.Record<string, Level | undefined>;

// Test files no script runs, each with the reason.
const byHand = {} satisfies globalThis.Record<string, string>;

type Script = keyof typeof scripts | "by hand" | typeof playwright;

const Manifest = Schema.fromJsonString(Schema.Struct({ scripts: Schema.Record(Schema.String, Schema.String) }));

const isSetting = (word: string) => /^[A-Z_]+=/u.test(word);

// A script's words, with quotes dropped as the shell drops them.
const wordsOf = (script: string) =>
  Array.map(Array.fromIterable(String.matchAll(/'[^']*'|\S+/gu)(script)), ([word]) => String.replaceAll("'", "")(word));

// A script's words after `vitest run`, past any leading `NAME=value` setting.
const vitestArguments = (script: string) => {
  const [first, second, ...rest] = Array.dropWhile(wordsOf(script), isSetting);

  return first === "vitest" && second === "run" ? Result.succeed(rest) : Result.fail(script);
};

// The `NAME=value` settings a script starts with.
const settingsOf = (script: string) => Array.takeWhile(wordsOf(script), isSetting);

const packageRoot = Effect.gen(function* () {
  const path = yield* Path.Path;

  return yield* path.fromFileUrl(new URL("../../", import.meta.url));
});

// One Vitest in this process, closed after `use`.
const withVitest = <A>(options: Vitest.CliOptions, use: (vitest: Vitest.Vitest) => Promise<A>) =>
  Effect.acquireUseRelease(
    Effect.promise(() => Vitest.createVitest({ ...options, watch: false })),
    (vitest) => Effect.promise(() => use(vitest)),
    (vitest) => Effect.promise(() => vitest.close()),
  );

// The files `vitest run` would run for a script's arguments, asked of Vitest in this process, so Vitest's own include,
// exclude and filters decide, and relative to the package, as the scripts name them. Six `vitest list` processes took
// about 5 seconds of CPU on an idle machine and passed the hook's 10 seconds on a busy one; in one process the first
// listing loads Vitest in about half a second and each later one takes tens of milliseconds.
const listed = Effect.fnUntraced(function* (root: string, args: ReadonlyArray<string>) {
  const path = yield* Path.Path;
  const { filter, options } = Vitest.parseCLI(["vitest", "run", ...args]);
  const { exclude: added, ...rest } = options;

  // The CLI adds `--exclude` to the config's exclude (`normalizeCliOptions` in
  // `vitest/dist/chunks/cac.CLrZKo1g.js:2353-2356`, then `index.1TqnEahn.js:8974`, at 5.0.5). It pushes onto that
  // array, which is Vitest's shared default when the config sets none (`defaults.B1FCaFfh.js:6`), so every later
  // Vitest in this process would inherit the patterns. The listing adds them to a copy of the config's exclude
  // instead. An `exclude` key set to `undefined` would replace the default, so a script without `--exclude` sets none.
  const own = yield* added === undefined
    ? Effect.succeed({ ...rest, root })
    : Effect.map(
        withVitest({ root }, ({ config }) => Promise.resolve(Array.copy(config.exclude))),
        (configured) => ({
          ...rest,
          root,
          exclude: Array.appendAll(configured, Array.ensure(added)),
        }),
      );

  const specifications = yield* withVitest(own, (vitest) => vitest.getRelevantTestSpecifications(filter));

  return Array.map(specifications, ({ moduleId }) => path.relative(root, moduleId));
});

// Every file under test/ that Vitest's own include collects, as `vitest run test` lists them: the config's patterns
// decide which endings count, not a copy of them here. The Playwright files under test/browser match it too.
const testFiles = (root: string) => Effect.map(listed(root, ["test"]), Array.sort(Order.String));

const runsOf = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* packageRoot;
  const manifestText = yield* fs.readFileString(path.join(root, "package.json"));
  const manifest = yield* Schema.decodeEffect(Manifest)(manifestText);

  const argumentsOf = Record.map(scripts, (_, script) =>
    Result.match(vitestArguments(manifest.scripts[script] ?? ""), {
      onSuccess: Effect.succeed,
      onFailure: (text) => Effect.die(`${script} is not a vitest run command: ${text}`),
    }),
  );

  const runs = yield* Effect.forEach(
    Record.keys(scripts),
    (script) =>
      Effect.gen(function* () {
        const args = yield* argumentsOf[script];
        const files = yield* listed(root, args);

        return [script, files] as const;
      }),
    { concurrency: 1 },
  );

  const settings = Record.map(scripts, (_, script) => settingsOf(manifest.scripts[script] ?? ""));
  const files = yield* testFiles(root);

  return { root, runs, files, settings };
});

// Listed once for the file: each listing loads Vitest's config.
class Runs extends Context.Service<Runs, Effect.Success<typeof runsOf>>()(
  "@pourover/infra/test/node/test-scripts.test/Runs",
) {}

const listedRuns = Layer.effect(Runs, runsOf).pipe(Layer.provideMerge(NodeServices.layer));

// A Playwright file is run by the one Vitest file of test:browser, so it belongs to that script, at the plan's
// browser level.
const playwright = "test:browser (Playwright)";

const scriptsListing = (runs: ReadonlyArray<readonly [Script, ReadonlyArray<string>]>, file: string) =>
  Array.map(
    Array.filter(
      Array.appendAll(runs, [
        ["by hand", Record.keys(byHand)],
        [playwright, suites.browser.runs(`apps/infra/${file}`) ? [file] : []],
      ] as const),
      ([, files]) => Array.contains(files, file),
    ),
    ([script]) => script,
  );

const levelOf = (script: Script): Level | undefined => {
  if (script === "by hand") {
    return undefined;
  }

  return script === playwright ? "browser" : scripts[script];
};

describe("the infra test scripts", () => {
  it.layer(listedRuns, { excludeTestServices: true })((node) => {
    node.effect(
      "run every test file under test/ in exactly one script, and the proof plan names that script's level for it",
      () =>
        Effect.gen(function* () {
          const { runs, files } = yield* Runs;

          const owners = Array.map(files, (file) => ({ file, scripts: scriptsListing(runs, file) }));

          const levels = Array.map(files, (file) => ({
            file,
            levels: Array.filter(["check", "local", "grants", "browser", "deployed"] as const, (level) =>
              suites[level].runs(`apps/infra/${file}`),
            ),
          }));

          const expectedLevels = Array.map(owners, ({ file, scripts: owning }) => ({
            file,
            levels: Array.filter(Array.map(owning, levelOf), Predicate.isNotUndefined),
          }));

          expect(Array.length(files)).toBeGreaterThan(60);
          expect(Array.filter(files, (file) => String.endsWith(".spec.ts")(file))).not.toStrictEqual([]);
          expect(
            Array.filter(owners, ({ scripts: owning }) => Array.length(owning) !== 1),
            "move each file under a folder exactly one script of apps/infra/package.json runs, or name it in `byHand`",
          ).toStrictEqual([]);
          expect(
            Array.flatMap(runs, ([script, listedFiles]) =>
              Array.map(Array.difference(listedFiles, files), (file) => ({ script, file })),
            ),
          ).toStrictEqual([]);
          expect(levels, "update `suites` in tools/proof/src/ProofPlan.ts to match the scripts").toStrictEqual(
            expectedLevels,
          );
        }),
      120_000,
    );

    // test/support/vitestSetup.ts refuses the network to every file a script with this setting runs, whatever its
    // folder, so the setting, not a list of folders, is what pnpm check's files have in common.
    node.effect("refuse the network to every file pnpm check runs, and to no other script's", () =>
      Effect.gen(function* () {
        const { settings } = yield* Runs;

        expect(
          Record.map(settings, (words) => Array.contains(words, "REFUSE_NETWORK=1")),
          "only the `test` script sets REFUSE_NETWORK=1; the others deploy and need the network",
        ).toStrictEqual({
          test: true,
          "test:local": false,
          "test:grants-local": false,
          "test:browser": false,
          "test:deployed": false,
          "test:scenarios:full": false,
        });
      }),
    );

    // A second line behind the network guard (test/support/refuseNetwork.ts). It reads each file's own static
    // imports, so it misses a specifier built at run time, a helper module that imports the harness, and a deploy
    // through Alchemist's plan and apply, which needs no harness; the network guard refuses those.
    node.effect(
      "import no deploy harness in a file that pnpm check runs",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { root, runs } = yield* Runs;
          const checked = Array.flatMap(runs, ([script, files]) => (script === "test" ? files : []));

          const harnessed = yield* Effect.forEach(
            checked,
            (file) =>
              Effect.map(fs.readFileString(path.join(root, file)), (source) => ({
                file,
                imports: Result.match(runtimeImports(file, source), {
                  onSuccess: Array.filter((specifier) => String.startsWith("@alchemy.run/test")(specifier)),
                  onFailure: (errors) => errors,
                }),
              })),
            { concurrency: 1 },
          );

          expect(Array.length(checked)).toBeGreaterThan(30);
          expect(
            Array.filter(harnessed, ({ imports }) => Array.isReadonlyArrayNonEmpty(imports)),
            "a file that deploys, locally or to an account, belongs under test/local or beside the deployed suites",
          ).toStrictEqual([]);
        }),
      120_000,
    );
  });
});
