import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

import { assert } from "@effect/vitest";

type Workspace = {
  // A repository config to lint with through `-c`, in place of the copied root config oxlint would find.
  readonly chosenConfig?: string;
  readonly configs: ReadonlyArray<string>;
  readonly linked: ReadonlyArray<string>;
  readonly tsconfig: Schema.JsonObject;
};

export type Fixture = { readonly name: string; readonly file: string; readonly source: string };

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));

const Report = Schema.Struct({
  diagnostics: Schema.Array(Schema.Struct({ code: Schema.String, filename: Schema.String, severity: Schema.String })),
});

// The lines of oxlint's own output a failure keeps, enough for a config or plugin error, which oxlint prints as text.
const KEPT_LINES = 20;

const headOf = (text: string) => Function.pipe(String.split("\n")(text), Array.take(KEPT_LINES), Array.join("\n"));

class OxlintReportUnreadable extends Schema.TaggedError<OxlintReportUnreadable, { readonly brand: unique symbol }>()(
  "OxlintReportUnreadable",
  {
    exitCode: Schema.Int,
    stdout: Schema.String,
    stderr: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message() {
    return `oxlint exited ${this.exitCode} and its stdout is not the JSON this test reads; the cause says why.\nstdout:\n${headOf(this.stdout)}\nstderr:\n${headOf(this.stderr)}`;
  }
}

type OxlintRun = { readonly exitCode: number; readonly stdout: string; readonly stderr: string };

export const repositoryRoot = Effect.gen(function* () {
  const path = yield* Path.Path;

  return yield* path.fromFileUrl(new URL("../../../../", import.meta.url));
});

// Runs the repository's own oxlint, the patched binary `pnpm lint` runs, in `cwd`.
export const runOxlint = Effect.fn("runOxlint")(function* ({
  cwd,
  args,
}: {
  readonly cwd: string;
  readonly args: ReadonlyArray<string>;
}) {
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const repository = yield* repositoryRoot;
  const command = ChildProcess.make(path.join(repository, "node_modules/.bin/oxlint"), args, { cwd });

  const [stdout, stderr, exitCode] = yield* Effect.scoped(
    Effect.flatMap(spawner.spawn(command), (handle) =>
      Effect.all(
        [
          handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
          handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      ),
    ),
  );

  return { exitCode, stdout, stderr } satisfies OxlintRun;
});

// Decodes oxlint's stdout as JSON of `schema`. A failure keeps the run and the decode error, which tells output that
// is not JSON from JSON of another shape.
export const readOutput = <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S, run: OxlintRun) =>
  Schema.decodeEffect(Schema.fromJsonString(schema))(run.stdout).pipe(
    Effect.mapError((cause) => OxlintReportUnreadable.make({ ...run, cause })),
  );

// The task whose cache key must hold every config a fixture copies, or a cached pass hides a config change.
const TASK = "@pourover/oxlint-plugins#test";

const TurboTask = Schema.Struct({ inputs: Schema.String.pipe(Schema.Array, Schema.optional) });

const decodeTurbo = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ tasks: Schema.Record(Schema.String, TurboTask) })),
);

// Lints every fixture in one oxlint run over one workspace, and answers its exit code and the sorted rule codes a file
// raised.
const lint = Effect.fn("lint")(function* (
  { chosenConfig, configs, linked, tsconfig }: Workspace,
  fixtures: ReadonlyArray<Fixture>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repository = yield* repositoryRoot;
  const turboJson = yield* fs.readFileString(path.join(repository, "turbo.json"));

  const turbo = yield* decodeTurbo(turboJson);

  const hashed = Record.get(turbo.tasks, TASK).pipe(
    Option.flatMapNullishOr((task) => task.inputs),
    Option.getOrElse(() => []),
  );

  const unhashed = Array.filter(configs, (config) => !Array.contains(hashed, `$TURBO_ROOT$/${config}`));

  assert.deepStrictEqual(unhashed, [], `turbo.json must list each copied config in ${TASK}'s inputs`);

  const workspace = yield* fs.makeTempDirectoryScoped();

  const write = Effect.fn("write")(function* (relative: string, content: string) {
    const target = path.join(workspace, relative);

    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.writeFileString(target, content);
  });

  yield* Effect.forEach(
    configs,
    (config) => Effect.flatMap(fs.readFileString(path.join(repository, config)), (content) => write(config, content)),
    { concurrency: 1 },
  );

  yield* Effect.forEach(
    linked,
    (relative) =>
      Effect.gen(function* () {
        const link = path.join(workspace, relative);

        yield* fs.makeDirectory(path.dirname(link), { recursive: true });
        yield* fs.symlink(path.join(repository, relative), link);
      }),
    { concurrency: 1 },
  );

  const workspaceUrl = yield* path.toFileUrl(workspace);

  const tsconfigJson = yield* encodeJson(tsconfig);

  yield* write("tsconfig.json", tsconfigJson);

  yield* Effect.forEach(
    fixtures,
    ({ file, source }) => write(file, String.replaceAll("{{workspace}}", workspaceUrl.pathname)(source)),
    { concurrency: 1 },
  );

  const files = Array.map(fixtures, ({ file }) => file);

  const chosen = chosenConfig === undefined ? [] : ["-c", path.join(repository, chosenConfig)];

  const run = yield* runOxlint({
    cwd: workspace,
    args: [...chosen, "--ignore-pattern", "repos/**", "--deny-warnings", "--format", "json", ...files],
  });

  const report = yield* readOutput(Report, run);

  const codesOf = (file: string, severities?: ReadonlyArray<string>) =>
    Function.pipe(
      report.diagnostics,
      Array.filter(
        ({ filename, severity }) =>
          filename === file && (severities === undefined || Array.contains(severities, severity)),
      ),
      Array.map(({ code }) => code),
      Array.dedupe,
      Array.sort(Order.String),
    );

  return { exitCode: run.exitCode, codesOf };
});

// Lints every fixture in one oxlint run, and answers the codes keyed by each fixture's file.
export const lintFixtures = Effect.fn("lintFixtures")(function* (
  workspace: Workspace,
  fixtures: ReadonlyArray<Fixture>,
) {
  const { exitCode, codesOf } = yield* lint(workspace, fixtures);

  return {
    exitCode,
    codes: Record.fromEntries(Array.map(fixtures, ({ file }) => [file, codesOf(file)] as const)),
    errors: Record.fromEntries(Array.map(fixtures, ({ file }) => [file, codesOf(file, ["error"])] as const)),
  };
});

export const lintFixture = Effect.fn("lintFixture")(function* (workspace: Workspace, fixture: Fixture) {
  const { exitCode, codesOf } = yield* lint(workspace, [fixture]);

  return { exitCode, codes: codesOf(fixture.file) };
});
