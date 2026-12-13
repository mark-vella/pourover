import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Yaml from "effect/encoding/Yaml";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import { resolveConfig } from "vitest/node";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";

// `vitest` as a word of the command, as in `vitest run` or `pnpm exec vitest`.
const runsVitest = (script: string) => /(?:^|[\s;&|(])vitest(?:\s|$)/u.test(script);

const rootFlag = /^(?:--root|-r)(?:=|$)/u;

const configFlag = /^(?:--config|-c)(?:=(.*))?$/u;

const oneFile = /^[\w./@-]+$/u;

// The config a Vitest script makes Vitest read: its folder's own (none named), one named file, which the test then
// resolves too, or a reason the test cannot vouch for it. A root moves where every config is found, so it is refused.
const configOf = (script: string): Result.Result<Option.Option<string>, string> => {
  const words = String.split(String.trim(script), /\s+/u);

  if (Array.some(words, (word) => rootFlag.test(word))) {
    return Result.fail("picks another root");
  }

  const named = Array.flatMap(words, (word: string, index: number): ReadonlyArray<string> => {
    const maybeMatch = String.match(word, configFlag);
    const next: string = Option.getOrElse(Array.get(words, index + 1), () => "");

    return Function.pipe(
      maybeMatch,
      Option.map((groups): string => groups[1] ?? next),
      Array.fromOption,
    );
  });

  if (Array.isReadonlyArrayEmpty(named)) {
    return Result.succeed(Option.none());
  }

  const [file, ...rest] = named;

  return Array.isReadonlyArrayEmpty(rest) && file !== undefined && oneFile.test(file)
    ? Result.succeed(Option.some(file))
    : Result.fail("names a config the test cannot read as one file");
};

const parentOf = Function.flow(String.match(/^([\w./-]+)\/\*$/u), Option.flatMap(Array.get(1)));

// Every pnpm workspace, the root included, read from pnpm-workspace.yaml. Only `<folder>/*` patterns are expanded,
// and the test fails on any other, so a new kind of pattern cannot hide its workspaces.
const workspaces = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* path.fromFileUrl(new URL("../../../", import.meta.url));
  const text = yield* fs.readFileString(path.join(root, "pnpm-workspace.yaml"));
  const parsed = yield* Effect.fromResult(Yaml.parse(text));

  const { packages } = yield* Function.pipe(
    parsed,
    Schema.decodeUnknownEffect(Schema.Struct({ packages: Schema.Array(Schema.String) })),
  );

  const folders = yield* Effect.forEach(
    Function.pipe(packages, Array.map(parentOf), Array.getSomes),
    (parent) =>
      Effect.gen(function* () {
        const entries = yield* fs.readDirectory(path.join(root, parent));

        const named = Function.pipe(
          entries,
          Array.sort(String.Order),
          Array.map((entry) => path.join(parent, entry)),
        );

        return yield* Effect.filter(named, (folder) => fs.exists(path.join(root, folder, "package.json")));
      }),
    { concurrency: 1 },
  );

  return {
    root,
    unsupported: Array.filter(packages, (pattern) => Option.isNone(parentOf(pattern))),
    folders: Array.prepend(Array.flatten(folders), "."),
  };
});

const vitestScripts = Effect.fnUntraced(function* (root: string, folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fs.readFileString(path.join(root, folder, "package.json"));

  const { scripts } = yield* Function.pipe(
    text,
    Schema.decodeEffect(
      Schema.fromJsonString(
        Schema.Struct({
          scripts: Schema.Record(Schema.String, Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
        }),
      ),
    ),
  );

  return Array.filter(Record.values(scripts), runsVitest);
});

// The plugins every workspace's config loads: the error equality that compares an Effect error's message, the
// empty-run guard, and the worker share that keeps `pnpm check`'s four Vitest runs within the machine's cores.
const required = ["pourover:error-equality", "pourover:fail-empty-run", "pourover:worker-share"];

// Resolved as `vitest run` in the folder resolves it, through Vitest's own config loader, so a comment, an unused
// import or a plugin left out of `plugins` does not count.
const guardOf = (options: { readonly root: string; readonly config?: string | undefined }) =>
  Effect.tryPromise({
    try: () => resolveConfig(options),
    catch: (cause) => `config does not resolve: ${cause instanceof Error ? cause.message : "unknown cause"}`,
  }).pipe(
    Effect.match({
      onFailure: Function.identity,
      onSuccess: (resolved) => {
        const missing = Array.difference(
          required,
          Array.map(resolved.plugins, (plugin) => plugin.name),
        );

        if (Array.isReadonlyArrayNonEmpty(missing)) {
          return `misses ${Array.join(missing, ", ")}`;
        }

        // A project that does not extend the root config loads none of its plugins, and this reads the root's only.
        return Array.isReadonlyArrayNonEmpty(resolved.test?.projects ?? [])
          ? "splits its tests into projects"
          : "loads all";
      },
    }),
  );

it.layer(NodeServices.layer, { excludeTestServices: true })((live) => {
  live.effect(
    "loads errorEquality, failEmptyRun and workerShare in the Vitest config of every workspace with a script that runs Vitest",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { root, unsupported, folders } = yield* workspaces;

        const scripts = yield* Effect.forEach(
          folders,
          (folder) => Effect.map(vitestScripts(root, folder), (found) => [folder, found] as const),
          { concurrency: 1 },
        );

        const tested = Array.filter(scripts, ([, found]) => Array.isReadonlyArrayNonEmpty(found));

        const guards = yield* Effect.forEach(
          tested,
          ([folder]) => Effect.map(guardOf({ root: path.join(root, folder) }), (guard) => [folder, guard] as const),
          { concurrency: 1 },
        );

        const configs = Array.flatMap(tested, ([folder, found]) =>
          Array.map(found, (script) => [folder, script, configOf(script)] as const),
        );

        const refused = Array.flatMap(configs, ([folder, script, config]) =>
          config.pipe(
            Result.getFailure,
            Option.map((reason) => [folder, script, reason] as const),
            Array.fromOption,
          ),
        );

        const named = Array.flatMap(configs, ([folder, , config]) =>
          config.pipe(
            Result.getSuccess,
            Option.flatten,
            Option.map((file) => [folder, file] as const),
            Array.fromOption,
          ),
        );

        // A script that names its own config is vouched for only when that config loads the guard too.
        const namedGuards = yield* Effect.forEach(
          named,
          ([folder, file]) =>
            Effect.map(
              guardOf({ root: path.join(root, folder), config: file }),
              (guard) => [folder, file, guard] as const,
            ),
          { concurrency: 1 },
        );

        expect(unsupported).toEqual([]);
        expect(Array.map(tested, ([folder]) => folder)).toEqual(
          expect.arrayContaining(["apps/infra", "packages/auth", "tools/vitest-config"]),
        );
        expect(refused).toEqual([]);
        expect(Array.filter(guards, ([, guard]) => guard !== "loads all")).toEqual([]);
        expect(Array.filter(namedGuards, ([, , guard]) => guard !== "loads all")).toEqual([]);
      }),
    60_000,
  );
});
