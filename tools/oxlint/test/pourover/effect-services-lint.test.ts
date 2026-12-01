import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Jsonc from "effect/encoding/Jsonc";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { lintFixture } from "../support/real-lint.ts";
import type { Fixture } from "../support/real-lint.ts";

type Rejection = Fixture & { readonly codes: ReadonlyArray<string> };

const LIVE = "pourover-effect-services(live-suffix)";

const INPUT = "pourover-effect-services(one-input)";

const SLEEP = "eslint(no-restricted-properties)";

// effecttsgo/deterministic-keys wants a service's key to be its module's path, here relative to the temporary
// workspace, which has no package.json, with the class name after it when the two differ.
const keyOf = (file: string) => {
  const module = String.replace(/\.ts$/u, "")(file);

  return String.endsWith("/Probe")(module) ? module : `${module}/Probe`;
};

const liveConstant = (file: string) => `import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export class Probe extends Context.Service<Probe, { readonly check: Effect.Effect<void> }>()("${keyOf(file)}", {
  make: Effect.succeed({ check: Effect.void }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}

export const ProbeLive = Layer.effect(Probe, Probe.make);
`;

const ownLayer = (file: string) => `import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export class Probe extends Context.Service<Probe, { readonly check: Effect.Effect<void> }>()("${keyOf(file)}", {
  make: Effect.succeed({ check: Effect.void }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
`;

const oneNamedInput = (file: string) => `import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

type ProbeService = {
  readonly send: (input: { readonly to: string; readonly body: string }) => Effect.Effect<void>;
};

export class Probe extends Context.Service<Probe, ProbeService>()("${keyOf(file)}") {}
`;

const delayed = `import * as Effect from "effect/Effect";

export const later = Effect.void.pipe(Effect.delay("1 second"));
`;

const slept = `import * as Effect from "effect/Effect";

export const later = Effect.sleep("1 second");
`;

// One file that breaks all three pins: each rule's code is in the report only while that rule is on for the file, so
// a config that turns any one of them off where the file sits changes the codes.
const everyDeparture = (file: string) => `${liveConstant(file)}
type ProbeInputs = {
  readonly send: (to: string, body: string) => Effect.Effect<void>;
};

export class Inputs extends Context.Service<Inputs, ProbeInputs>()("${String.replace(/\.ts$/u, "")(file)}/Inputs") {}

export const later = Effect.void.pipe(Effect.delay("1 second"));
`;

// A git hook exports GIT_DIR and friends, which would send the call to another repository (copied from
// repositoryLocalEnvironment in tools/proof/src/Git.ts).
const repositoryLocalEnvironment = {
  GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
  GIT_CONFIG: undefined,
  GIT_CONFIG_PARAMETERS: undefined,
  GIT_CONFIG_COUNT: undefined,
  GIT_OBJECT_DIRECTORY: undefined,
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_IMPLICIT_WORK_TREE: undefined,
  GIT_GRAFT_FILE: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_NO_REPLACE_OBJECTS: undefined,
  GIT_REPLACE_REF_BASE: undefined,
  GIT_PREFIX: undefined,
  GIT_SHALLOW_FILE: undefined,
  GIT_COMMON_DIR: undefined,
};

const rootOf = Effect.gen(function* () {
  const path = yield* Path.Path;

  return yield* path.fromFileUrl(new URL("../../../../", import.meta.url));
});

// Every oxlint config in the checkout, read from git, so a workspace that gains a config that turns a rule off is
// copied into the fixture's workspace with no hand list to keep.
const configs = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  const root = yield* rootOf;

  const command = ChildProcess.make("git", ["ls-files", "-z", "--", "*.oxlintrc.json", ":!repos"], {
    cwd: root,
    env: { ...repositoryLocalEnvironment, GIT_CEILING_DIRECTORIES: path.dirname(root) },
    extendEnv: true,
  });

  const [stdout, exitCode] = yield* Effect.scoped(
    Effect.flatMap(spawner.spawn(command), (handle) =>
      Effect.all([handle.stdout.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode], {
        concurrency: "unbounded",
      }),
    ),
  );

  expect(exitCode).toBe(0);

  return Array.sort(Array.filter(String.split("\0")(stdout), String.isNonEmpty), String.Order);
});

const RootConfig = Schema.Struct({
  rules: Schema.Struct({
    "pourover-import-boundaries/dependency-direction": Schema.Tuple([
      Schema.String,
      Schema.Struct({ workspaces: Schema.Record(Schema.String, Schema.String) }),
    ]),
  }),
});

// Every workspace's folder, from the dependency-direction map, which workspace-map.test.ts holds equal to
// pnpm-workspace.yaml.
const workspaces = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* rootOf;

  const text = yield* fs.readFileString(path.join(root, ".oxlintrc.json"));
  const parsed = yield* Effect.fromResult(Jsonc.parse(text));
  const config = yield* Schema.decodeUnknownEffect(RootConfig)(parsed);
  const [, map] = config.rules["pourover-import-boundaries/dependency-direction"];

  return Array.sort(Record.values(map.workspaces), String.Order);
});

const folderOf = (config: string) => String.slice(0, -"/.oxlintrc.json".length)(config);

const workspaceOf = (config: ReadonlyArray<string>) => ({
  configs: config,
  // Only the plugin folders and the web apps' Foldkit plugin are linked, so every fixture, one under tools/oxlint
  // included, is written into the temporary workspace and never through a link into the checkout.
  linked: [
    "node_modules",
    "tools/oxlint/pourover",
    "tools/oxlint/anti-slop",
    ...Array.map(Array.filter(config, String.startsWith("apps/www-")), (file) => `${folderOf(file)}/node_modules`),
  ],
  tsconfig: {
    compilerOptions: {
      strict: true,
      module: "nodenext",
      target: "es2022",
      noEmit: true,
      allowImportingTsExtensions: true,
    },
    include: ["**/*.ts"],
  },
});

const at = (name: string, file: string, source: (file: string) => string, codes: ReadonlyArray<string>) => ({
  name,
  file,
  source: source(file),
  codes,
});

const SERVICE_CODES = [LIVE, INPUT];

const ALL_CODES = [SLEEP, LIVE, INPUT];

// In each workspace: its src, where only the service rules apply, because the sleep rule is for tests; and the files the
// sleep rule covers, a test helper, a test file one folder down and a test file directly under test/, where every real
// test sits. A web app keeps its tests in src (FOLDKIT.md), so there they are src/testing, a test beside the code and the
// Vitest setup.
const rejectingIn = (folders: ReadonlyArray<string>): ReadonlyArray<Rejection> =>
  Array.flatMap(folders, (folder) =>
    String.startsWith("apps/www-")(folder)
      ? [
          at(`every departure in ${folder}/src`, `${folder}/src/Probe.ts`, everyDeparture, SERVICE_CODES),
          at(`every departure in ${folder}/src/testing`, `${folder}/src/testing/Probe.ts`, everyDeparture, ALL_CODES),
          at(`every departure in a test in ${folder}/src`, `${folder}/src/Probe.test.ts`, everyDeparture, ALL_CODES),
          at(`every departure in ${folder}'s Vitest setup`, `${folder}/src/vitestSetup.ts`, everyDeparture, ALL_CODES),
        ]
      : Array.appendAll(
          [
            at(`every departure in ${folder}/src`, `${folder}/src/Probe.ts`, everyDeparture, SERVICE_CODES),
            at(
              `every departure in a test helper in ${folder}`,
              `${folder}/test/support/Probe.ts`,
              everyDeparture,
              ALL_CODES,
            ),
            at(
              `every departure in a test in ${folder}`,
              `${folder}/test/probe/Probe.test.ts`,
              everyDeparture,
              ALL_CODES,
            ),
          ],
          [
            at(
              `every departure in a top-level test in ${folder}`,
              `${folder}/test/Probe.test.ts`,
              everyDeparture,
              ALL_CODES,
            ),
          ],
        ),
  );

// apps/infra lets only the files it lists wait on real time, so a new local workerd test or fixture is refused.
const unlistedInInfra: ReadonlyArray<Rejection> = [
  at("Effect.sleep in an unlisted local workerd test", "apps/infra/test/local/probe.test.ts", () => slept, [SLEEP]),
  at("Effect.sleep in an unlisted local workerd fixture", "apps/infra/test/local/probe/worker.ts", () => slept, [
    SLEEP,
  ]),
  at("Effect.delay in an unlisted browser fixture", "apps/infra/test/browser/probe/worker.ts", () => delayed, [SLEEP]),
];

const passing: ReadonlyArray<Fixture> = [
  at("a service class's own layer", "apps/backend/src/Probe.ts", ownLayer, []),
  at("one named input", "packages/onboarding/src/Probe.ts", oneNamedInput, []),
  { name: "Effect.delay in source", file: "apps/backend/src/probe.ts", source: delayed },
  {
    name: "Effect.sleep in a listed local workerd fixture",
    file: "apps/infra/test/local/redelivery/worker.ts",
    source: slept,
  },
  {
    name: "Effect.delay in a listed deployed suite",
    file: "apps/infra/test/client-maintenance.test.ts",
    source: delayed,
  },
];

describe("the service rules and the widened sleep rule through the real oxlint and the checked-in configs", () => {
  it.layer(NodeServices.layer)((withFiles) => {
    withFiles.effect(
      "rejects each planted departure in every workspace, and passes its allowed neighbours",
      () =>
        Effect.gen(function* () {
          const found = yield* configs;
          const folders = yield* workspaces;
          const workspace = workspaceOf(found);

          expect(found).toContain(".oxlintrc.json");
          // A config outside every workspace would hold rules no fixture below sits under.
          expect(
            Array.filter(found, (config) => config !== ".oxlintrc.json" && !Array.contains(folders, folderOf(config))),
          ).toStrictEqual([]);

          const rejecting = Array.appendAll(rejectingIn(folders), unlistedInInfra);

          const rejected = yield* Effect.forEach(
            rejecting,
            (fixture) => Effect.map(lintFixture(workspace, fixture), (result) => ({ name: fixture.name, ...result })),
            { concurrency: 1 },
          );

          const passed = yield* Effect.forEach(
            passing,
            (fixture) => Effect.map(lintFixture(workspace, fixture), (result) => ({ name: fixture.name, ...result })),
            { concurrency: 1 },
          );

          expect(rejected).toStrictEqual(Array.map(rejecting, ({ name, codes }) => ({ name, exitCode: 1, codes })));
          expect(passed).toStrictEqual(Array.map(passing, ({ name }) => ({ name, exitCode: 0, codes: [] })));
        }),
      300_000,
    );
  });
});
