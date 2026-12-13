import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it, vi } from "@effect/vitest";

import {
  GitCommandFailed,
  SubtreeHistoryMissing,
  type VendoredPackage,
  VendoredPackageJsonInvalid,
  WorkspaceYamlInvalid,
  findDrift,
  findUnlicensedCopies,
  readPins,
  runGit,
  vendoredPackages,
} from "../src/VendoredRepos.ts";

type FixtureContent = string | Schema.JsonObject;

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));

// A file's content is its text, or a value written as its JSON text.
const writeFixture = Effect.fn("writeFixture")(function* (files: ReadonlyArray<readonly [string, FixtureContent]>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();

  yield* Effect.forEach(
    files,
    ([file, content]) =>
      Effect.gen(function* () {
        const target = path.join(root, file);
        const text = yield* Predicate.isString(content) ? Effect.succeed(content) : encodeJson(content);

        yield* fs.makeDirectory(path.dirname(target), { recursive: true });
        yield* fs.writeFileString(target, text);
      }),
    { concurrency: 1 },
  );

  return root;
});

const packageJson = (name: string, version: string) => ({ name, version });

const git = (root: string, args: ReadonlyArray<string>) =>
  runGit(root, [
    "-c",
    "user.name=fixture",
    "-c",
    "user.email=fixture@example.com",
    "-c",
    "commit.gpgsign=false",
    ...args,
  ]);

const commit = Effect.fn("commit")(function* (root: string, message: string) {
  yield* git(root, ["init", "-q"]);
  yield* git(root, ["commit", "-q", "--allow-empty", "-m", message]);
});

const commitSubtreeSquash = (root: string, repo: string, split: string) =>
  commit(root, `Squashed 'repos/${repo}/' content\n\ngit-subtree-dir: repos/${repo}\ngit-subtree-split: ${split}`);

const inheritEnvironment = (variables: Record.ReadonlyRecord<string, string>) =>
  Effect.acquireRelease(
    Effect.forEach(Record.toEntries(variables), ([name, value]) => Effect.sync(() => vi.stubEnv(name, value)), {
      concurrency: 1,
      discard: true,
    }),
    () => Effect.sync(() => vi.unstubAllEnvs()),
  );

const drizzleSplit = "ab785fcd99710d6d136ffbfd121b7aeb96e4d51d";

const foldkitCanarySplit = "f3be22cfeefed437164ad614d08b16d9000e0703";

const foldkitPackages: ReadonlyArray<VendoredPackage> = [
  { repo: "foldkit", packageJson: "packages/foldkit/package.json", pinnedIn: "runtime", name: "foldkit" },
  {
    repo: "foldkit",
    packageJson: "packages/oxlint-plugin-foldkit/package.json",
    pinnedIn: "development",
    name: "@foldkit/oxlint-plugin",
  },
];

const foldkitCanaryFixture = Effect.fn("foldkitCanaryFixture")(function* (foldkitPin: string) {
  const root = yield* writeFixture([
    [
      "pnpm-workspace.yaml",
      `catalogs:\n  runtime:\n    foldkit: ${foldkitPin}\n  development:\n    "@foldkit/oxlint-plugin": 0.15.3-canary.f3be22cfeefe\n`,
    ],
    ["repos/foldkit/packages/foldkit/package.json", packageJson("foldkit", "0.169.0")],
    ["repos/foldkit/packages/oxlint-plugin-foldkit/package.json", packageJson("@foldkit/oxlint-plugin", "0.15.3")],
  ]);

  yield* commitSubtreeSquash(root, "foldkit", foldkitCanarySplit);

  const pins = yield* readPins(root);

  return yield* findDrift(root, pins, foldkitPackages);
});

const effectUiSplit = "9a74c8278e18ceea2ef0aa153d1b78fb69a8694a";

const effectUiPackages: ReadonlyArray<VendoredPackage> = [
  { repo: "effect-ui", packageJson: "packages/ui/package.json", pinnedIn: "runtime", name: "@effect/ui" },
  {
    repo: "effect-ui",
    packageJson: "packages/ui-kit/package.json",
    pinnedIn: "development",
    name: "@effect/ui-kit",
  },
];

const effectUiFixture = Effect.fn("effectUiFixture")(function* (uiPin: string, uiVersion: string) {
  const root = yield* writeFixture([
    [
      "pnpm-workspace.yaml",
      `catalogs:\n  runtime:\n    "@effect/ui": ${uiPin}\n  development:\n    "@effect/ui-kit": https://pkg.pr.new/Effect-TS/ui/@effect/ui-kit@9a74c82\n`,
    ],
    ["repos/effect-ui/packages/ui/package.json", packageJson("@effect/ui", uiVersion)],
    ["repos/effect-ui/packages/ui-kit/package.json", packageJson("@effect/ui-kit", "0.0.0")],
  ]);

  yield* commitSubtreeSquash(root, "effect-ui", effectUiSplit);

  const pins = yield* readPins(root);

  return yield* findDrift(root, pins, effectUiPackages);
});

describe("vendored repos", () => {
  it.layer(NodeServices.layer)((withFiles) => {
    withFiles.effect("every vendored copy matches its pinned version", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const root = yield* path.fromFileUrl(new URL("../../../", import.meta.url));

        const pins = yield* readPins(root);

        const drift = yield* findDrift(root, pins, vendoredPackages);

        expect(drift).toEqual([]);
      }),
    );

    withFiles.effect("reports a vendored copy whose version or name differs from its pin", () =>
      Effect.gen(function* () {
        const root = yield* writeFixture([
          [
            "pnpm-workspace.yaml",
            'catalogs:\n  runtime:\n    alchemy: 2.0.0-beta.84\n    effect: 4.0.6\n  development:\n    "@effect/vitest": 4.0.6\n',
          ],
          ["repos/alchemy/packages/alchemy/package.json", packageJson("alchemy", "2.0.0-beta.83")],
          ["repos/effect/packages/effect/package.json", packageJson("effect", "4.0.6")],
          ["repos/effect/packages/vitest/package.json", packageJson("@effect/vitest-shared", "4.0.6")],
        ]);

        const pins = yield* readPins(root);

        const drift = yield* findDrift(root, pins, [
          { repo: "alchemy", packageJson: "packages/alchemy/package.json", pinnedIn: "runtime", name: "alchemy" },
          { repo: "effect", packageJson: "packages/effect/package.json", pinnedIn: "runtime", name: "effect" },
          {
            repo: "effect",
            packageJson: "packages/vitest/package.json",
            pinnedIn: "development",
            name: "@effect/vitest",
          },
        ]);

        expect(drift).toEqual([
          { name: "alchemy", pinned: "2.0.0-beta.84", vendored: "alchemy@2.0.0-beta.83" },
          { name: "@effect/vitest", pinned: "4.0.6", vendored: "@effect/vitest-shared@4.0.6" },
        ]);
      }),
    );

    withFiles.effect("compares a commit snapshot pin by its release version", () =>
      Effect.gen(function* () {
        const root = yield* writeFixture([
          [
            "pnpm-workspace.yaml",
            "catalogs:\n  runtime:\n    drizzle-orm: 1.0.0-rc.5-ab785fc\n  development:\n    drizzle-kit: 1.0.0-rc.5-ab785fc\n",
          ],
          ["repos/drizzle-orm/drizzle-orm/package.json", packageJson("drizzle-orm", "1.0.0-rc.5")],
          ["repos/drizzle-orm/drizzle-kit/package.json", packageJson("drizzle-kit", "1.0.0-rc.4")],
        ]);

        yield* commitSubtreeSquash(root, "drizzle-orm", drizzleSplit);

        const pins = yield* readPins(root);

        const drift = yield* findDrift(root, pins, [
          { repo: "drizzle-orm", packageJson: "drizzle-orm/package.json", pinnedIn: "runtime", name: "drizzle-orm" },
          {
            repo: "drizzle-orm",
            packageJson: "drizzle-kit/package.json",
            pinnedIn: "development",
            name: "drizzle-kit",
          },
        ]);

        expect(drift).toEqual([
          { name: "drizzle-kit", pinned: "1.0.0-rc.5-ab785fc", vendored: `drizzle-kit@1.0.0-rc.4 at ${drizzleSplit}` },
        ]);
      }),
    );

    withFiles.effect("reports a commit snapshot pin that names another subtree commit of the same release", () =>
      Effect.gen(function* () {
        const root = yield* writeFixture([
          ["pnpm-workspace.yaml", "catalogs:\n  runtime:\n    drizzle-orm: 1.0.0-rc.5-deadbee\n  development: {}\n"],
          ["repos/drizzle-orm/drizzle-orm/package.json", packageJson("drizzle-orm", "1.0.0-rc.5")],
        ]);

        yield* commitSubtreeSquash(root, "drizzle-orm", drizzleSplit);

        const pins = yield* readPins(root);

        const drift = yield* findDrift(root, pins, [
          { repo: "drizzle-orm", packageJson: "drizzle-orm/package.json", pinnedIn: "runtime", name: "drizzle-orm" },
        ]);

        expect(drift).toEqual([
          { name: "drizzle-orm", pinned: "1.0.0-rc.5-deadbee", vendored: `drizzle-orm@1.0.0-rc.5 at ${drizzleSplit}` },
        ]);
      }),
    );

    withFiles.effect("compares a canary snapshot pin by its release version and subtree commit", () =>
      Effect.gen(function* () {
        const drift = yield* foldkitCanaryFixture("0.169.0-canary.f3be22cfeefe");

        expect(drift).toEqual([]);
      }),
    );

    withFiles.effect("reports a canary snapshot pin that names another subtree commit of the same release", () =>
      Effect.gen(function* () {
        const drift = yield* foldkitCanaryFixture("0.169.0-canary.7ee214268c60");

        expect(drift).toEqual([
          {
            name: "foldkit",
            pinned: "0.169.0-canary.7ee214268c60",
            vendored: `foldkit@0.169.0 at ${foldkitCanarySplit}`,
          },
        ]);
      }),
    );

    withFiles.effect("reports a canary snapshot pin whose release differs from the vendored version", () =>
      Effect.gen(function* () {
        const drift = yield* foldkitCanaryFixture("0.170.0-canary.f3be22cfeefe");

        expect(drift).toEqual([
          {
            name: "foldkit",
            pinned: "0.170.0-canary.f3be22cfeefe",
            vendored: `foldkit@0.169.0 at ${foldkitCanarySplit}`,
          },
        ]);
      }),
    );

    withFiles.effect("compares a pkg.pr.new snapshot pin by its package name and subtree commit", () =>
      Effect.gen(function* () {
        const drift = yield* effectUiFixture("https://pkg.pr.new/Effect-TS/ui/@effect/ui@9a74c82", "0.0.0");

        expect(drift).toEqual([]);
      }),
    );

    withFiles.effect("reports a pkg.pr.new snapshot pin that names another subtree commit", () =>
      Effect.gen(function* () {
        const drift = yield* effectUiFixture("https://pkg.pr.new/Effect-TS/ui/@effect/ui@41c0b7e", "0.0.0");

        expect(drift).toEqual([
          {
            name: "@effect/ui",
            pinned: "https://pkg.pr.new/Effect-TS/ui/@effect/ui@41c0b7e",
            vendored: `@effect/ui@0.0.0 at ${effectUiSplit}`,
          },
        ]);
      }),
    );

    withFiles.effect("reports a pkg.pr.new snapshot pin that names another package", () =>
      Effect.gen(function* () {
        const drift = yield* effectUiFixture("https://pkg.pr.new/Effect-TS/ui/@effect/ui-kit@9a74c82", "0.0.0");

        expect(drift).toEqual([
          {
            name: "@effect/ui",
            pinned: "https://pkg.pr.new/Effect-TS/ui/@effect/ui-kit@9a74c82",
            vendored: `@effect/ui@0.0.0 at ${effectUiSplit}`,
          },
        ]);
      }),
    );

    withFiles.effect("reports a pkg.pr.new snapshot pin whose vendored copy is not the snapshot's 0.0.0", () =>
      Effect.gen(function* () {
        const drift = yield* effectUiFixture("https://pkg.pr.new/Effect-TS/ui/@effect/ui@9a74c82", "4.2.0");

        expect(drift).toEqual([
          {
            name: "@effect/ui",
            pinned: "https://pkg.pr.new/Effect-TS/ui/@effect/ui@9a74c82",
            vendored: `@effect/ui@4.2.0 at ${effectUiSplit}`,
          },
        ]);
      }),
    );

    withFiles.effect("fails a commit snapshot pin when git history has no subtree squash", () =>
      Effect.gen(function* () {
        const root = yield* writeFixture([
          ["pnpm-workspace.yaml", "catalogs:\n  runtime:\n    drizzle-orm: 1.0.0-rc.5-ab785fc\n  development: {}\n"],
          ["repos/drizzle-orm/drizzle-orm/package.json", packageJson("drizzle-orm", "1.0.0-rc.5")],
        ]);

        yield* commit(root, "Unrelated commit");

        const pins = yield* readPins(root);

        const error = yield* Effect.flip(
          findDrift(root, pins, [
            { repo: "drizzle-orm", packageJson: "drizzle-orm/package.json", pinnedIn: "runtime", name: "drizzle-orm" },
          ]),
        );

        expect(error).toBeInstanceOf(SubtreeHistoryMissing);
        expect(error).toMatchObject({ repo: "drizzle-orm", root });
      }),
    );

    withFiles.effect("reports git's own failure for a commit snapshot pin outside a git repository", () =>
      Effect.gen(function* () {
        const root = yield* writeFixture([
          ["pnpm-workspace.yaml", "catalogs:\n  runtime:\n    drizzle-orm: 1.0.0-rc.5-ab785fc\n  development: {}\n"],
          ["repos/drizzle-orm/drizzle-orm/package.json", packageJson("drizzle-orm", "1.0.0-rc.5")],
        ]);

        const pins = yield* readPins(root);

        const error = yield* Effect.flip(
          findDrift(root, pins, [
            { repo: "drizzle-orm", packageJson: "drizzle-orm/package.json", pinnedIn: "runtime", name: "drizzle-orm" },
          ]),
        );

        expect(error).toBeInstanceOf(GitCommandFailed);
        expect(error).toMatchObject({ root, exitCode: 128, stderr: expect.stringContaining("not a git repository") });
      }),
    );

    withFiles.effect("leaves the repository named by an inherited GIT_DIR untouched", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const outer = yield* fs.makeTempDirectoryScoped();
        const main = path.join(outer, "main");
        const linked = path.join(outer, "linked");

        yield* fs.makeDirectory(main);
        yield* commit(main, "Outer commit");
        yield* git(main, ["worktree", "add", "-q", linked]);

        const gitDirOutput = yield* git(linked, ["rev-parse", "--absolute-git-dir"]);
        const gitDir = String.trim(gitDirOutput);
        const headBefore = yield* git(linked, ["rev-parse", "HEAD"]);

        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* inheritEnvironment({ GIT_DIR: gitDir, GIT_INDEX_FILE: path.join(gitDir, "index"), GIT_PREFIX: "" });

            const squashed = yield* writeFixture([
              [
                "pnpm-workspace.yaml",
                "catalogs:\n  runtime:\n    drizzle-orm: 1.0.0-rc.5-ab785fc\n  development: {}\n",
              ],
              ["repos/drizzle-orm/drizzle-orm/package.json", packageJson("drizzle-orm", "1.0.0-rc.5")],
            ]);

            yield* commitSubtreeSquash(squashed, "drizzle-orm", drizzleSplit);

            const pins = yield* readPins(squashed);

            const drift = yield* findDrift(squashed, pins, [
              {
                repo: "drizzle-orm",
                packageJson: "drizzle-orm/package.json",
                pinnedIn: "runtime",
                name: "drizzle-orm",
              },
            ]);

            expect(drift).toEqual([]);
          }),
        );

        const headAfter = yield* git(linked, ["rev-parse", "HEAD"]);
        const bare = yield* git(main, ["config", "core.bare"]);

        expect({ head: headAfter, bare: String.trim(bare) }).toEqual({ head: headBefore, bare: "false" });
      }),
    );

    withFiles.effect("reads a pin from a workspace override by the package it targets", () =>
      Effect.gen(function* () {
        const root = yield* writeFixture([
          [
            "pnpm-workspace.yaml",
            'overrides:\n  "@effect/platform-node@4.0.6>@effect/platform-node-shared": 4.0.5\ncatalogs:\n  runtime: {}\n  development: {}\n',
          ],
          [
            "repos/effect/packages/platform/node-shared/package.json",
            packageJson("@effect/platform-node-shared", "4.0.6"),
          ],
        ]);

        const pins = yield* readPins(root);

        const drift = yield* findDrift(root, pins, [
          {
            repo: "effect",
            packageJson: "packages/platform/node-shared/package.json",
            pinnedIn: "overrides",
            name: "@effect/platform-node-shared",
          },
        ]);

        expect(drift).toEqual([
          { name: "@effect/platform-node-shared", pinned: "4.0.5", vendored: "@effect/platform-node-shared@4.0.6" },
        ]);
      }),
    );

    withFiles.effect("names the pnpm-workspace.yaml that fails to parse", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;

        const root = yield* writeFixture([["pnpm-workspace.yaml", "catalogs: [unclosed\n"]]);

        const error = yield* Effect.flip(readPins(root));

        expect(error).toBeInstanceOf(WorkspaceYamlInvalid);
        expect(error).toMatchObject({ workspace: path.join(root, "pnpm-workspace.yaml") });
      }),
    );

    withFiles.effect("names the vendored package.json that fails to decode", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;

        const root = yield* writeFixture([
          ["pnpm-workspace.yaml", "catalogs:\n  runtime:\n    effect: 4.0.6\n  development: {}\n"],
          ["repos/effect/packages/effect/package.json", { name: "effect" }],
        ]);

        const pins = yield* readPins(root);

        const error = yield* Effect.flip(
          findDrift(root, pins, [
            { repo: "effect", packageJson: "packages/effect/package.json", pinnedIn: "runtime", name: "effect" },
          ]),
        );

        expect(error).toBeInstanceOf(VendoredPackageJsonInvalid);
        expect(error).toMatchObject({
          packageJson: path.join(root, "repos/effect/packages/effect/package.json"),
        });
      }),
    );

    withFiles.effect("reports a package missing from its catalog", () =>
      Effect.gen(function* () {
        const root = yield* writeFixture([
          ["pnpm-workspace.yaml", "catalogs:\n  runtime:\n    effect: 4.0.6\n  development: {}\n"],
          ["repos/foldkit/packages/foldkit/package.json", packageJson("foldkit", "0.169.0")],
        ]);

        const pins = yield* readPins(root);

        const drift = yield* findDrift(root, pins, [
          { repo: "foldkit", packageJson: "packages/foldkit/package.json", pinnedIn: "runtime", name: "foldkit" },
        ]);

        expect(drift).toEqual([{ name: "foldkit", pinned: undefined, vendored: "foldkit@0.169.0" }]);
      }),
    );

    withFiles.effect("every vendored folder holds its upstream's LICENSE", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const root = yield* path.fromFileUrl(new URL("../../../", import.meta.url));

        const unlicensed = yield* findUnlicensedCopies(root);

        expect(unlicensed).toEqual([]);
      }),
    );

    withFiles.effect("reports a folder that holds or is named by an UPSTREAM.md and has no LICENSE", () =>
      Effect.gen(function* () {
        const root = yield* writeFixture([
          ["tools/lint/UPSTREAM.md", "Copied `rules/` here and `skills/design/` to `.agents/skills/design/`.\n"],
          ["tools/lint/index.ts", "export {};\n"],
          [".agents/skills/design/SKILL.md", "# Design\n"],
          ["tools/lint/vendor/style/UPSTREAM.md", "Copied with its notice.\n"],
          ["tools/lint/vendor/style/LICENSE", "MIT\n"],
          ["repos/other/UPSTREAM.md", "A vendored repository's own record.\n"],
        ]);

        yield* git(root, ["init", "-q"]);
        yield* git(root, ["add", "-A"]);

        const unlicensed = yield* findUnlicensedCopies(root);

        expect(unlicensed).toEqual([".agents/skills/design", "tools/lint"]);
      }),
    );
  });
});
