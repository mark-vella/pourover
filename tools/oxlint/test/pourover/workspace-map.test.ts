import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Jsonc from "effect/encoding/Jsonc";
import * as Yaml from "effect/encoding/Yaml";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

// `pourover-import-boundaries/dependency-direction` resolves a `@pourover/*` import through its hand-kept
// `workspaces` map, and fails an unmapped name, so the map must name every workspace and nothing else.

const readPatterns = Effect.fn("readPatterns")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const yaml = yield* fs.readFileString(path.join(root, "pnpm-workspace.yaml"));
  const parsed = yield* Effect.fromResult(Yaml.parse(yaml));

  const { packages } = yield* Function.pipe(
    parsed,
    Schema.decodeUnknownEffect(Schema.Struct({ packages: Schema.Array(Schema.String) })),
  );

  return packages;
});

const readRootConfig = Effect.fn("readRootConfig")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const text = yield* fs.readFileString(path.join(root, ".oxlintrc.json"));

  return yield* Effect.fromResult(Jsonc.parse(text));
});

const readWorkspaces = Effect.fn("readWorkspaces")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const packages = yield* readPatterns(root);

  const directories = yield* Effect.forEach(
    packages,
    (pattern) =>
      Effect.gen(function* () {
        // Every pattern today is `<folder>/*`; another form needs its own reading here.
        expect(String.endsWith(pattern, "/*")).toBe(true);

        const folder = String.slice(pattern, 0, -2);
        const entries = yield* fs.readDirectory(path.join(root, folder));

        const workspaces = yield* Effect.forEach(
          entries,
          (entry) =>
            fs
              .exists(path.join(root, folder, entry, "package.json"))
              .pipe(Effect.map((isWorkspace) => (isWorkspace ? Option.some(path.join(folder, entry)) : Option.none()))),
          { concurrency: 1 },
        );

        return Array.getSomes(workspaces);
      }),
    { concurrency: 1 },
  );

  const named = yield* Effect.forEach(
    Array.flatten(directories),
    (directory) =>
      Effect.gen(function* () {
        const json = yield* fs.readFileString(path.join(root, directory, "package.json"));

        const { name } = yield* Function.pipe(
          json,
          Schema.decodeEffect(Schema.fromJsonString(Schema.Struct({ name: Schema.String }))),
        );

        return [name, directory] as const;
      }),
    { concurrency: 1 },
  );

  return Record.fromEntries(named);
});

const readMap = Effect.fn("readMap")(function* (root: string) {
  const parsed = yield* readRootConfig(root);

  const config = yield* Function.pipe(
    parsed,
    Schema.decodeUnknownEffect(
      Schema.Struct({
        rules: Schema.Struct({
          "pourover-import-boundaries/dependency-direction": Schema.Tuple([
            Schema.String,
            Schema.Struct({ workspaces: Schema.Record(Schema.String, Schema.String) }),
          ]),
        }),
      }),
    ),
  );

  const [, { workspaces }] = config.rules["pourover-import-boundaries/dependency-direction"];

  return workspaces;
});

describe("the dependency-direction workspace map", () => {
  it.layer(NodeServices.layer)((files) => {
    files.effect("names every workspace in pnpm-workspace.yaml at its folder, and nothing else", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const root = yield* path.fromFileUrl(new URL("../../../../", import.meta.url));

        const workspaces = yield* readWorkspaces(root);
        const map = yield* readMap(root);

        expect(map).toEqual(workspaces);
      }),
    );

    files.effect("gives the test-placement rule pnpm-workspace.yaml's patterns", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const root = yield* path.fromFileUrl(new URL("../../../../", import.meta.url));

        const patterns = yield* readPatterns(root);
        const parsed = yield* readRootConfig(root);

        const config = yield* Function.pipe(
          parsed,
          Schema.decodeUnknownEffect(
            Schema.Struct({
              rules: Schema.Struct({
                "pourover-test-placement/in-test-folder": Schema.Tuple([
                  Schema.String,
                  Schema.Struct({ workspaces: Schema.Array(Schema.String) }),
                ]),
              }),
            }),
          ),
        );

        const [, { workspaces }] = config.rules["pourover-test-placement/in-test-folder"];

        expect(workspaces).toEqual(patterns);
      }),
    );
  });
});
