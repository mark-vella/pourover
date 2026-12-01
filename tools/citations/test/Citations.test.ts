import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it, vi } from "@effect/vitest";

import { TrackedFilesUnavailable, check, describe as describeFinding, listTracked } from "../src/Citations.ts";

const lines = (count: number) =>
  Array.join(
    Array.makeBy(count, (index) => `line ${index + 1}`),
    "\n",
  );

type Fixture = {
  readonly untracked?: ReadonlyArray<string>;
  readonly locked?: ReadonlyArray<string>;
  // Tracked in the index but absent from the working tree, as after `rm` without `git rm`.
  readonly deleted?: ReadonlyArray<string>;
};

// Writes the files into a temporary checkout, makes the `locked` ones unreadable, and checks `doc.md` against it.
const reportIn = Effect.fn("reportIn")(function* (
  files: Readonly<globalThis.Record<string, string>>,
  options: Fixture = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();

  yield* Effect.forEach(
    Record.toEntries(files),
    ([relative, content]) =>
      Effect.andThen(fs.makeDirectory(path.join(root, path.dirname(relative)), { recursive: true }), () =>
        fs.writeFileString(path.join(root, relative), content),
      ),
    { concurrency: 1 },
  );

  yield* Effect.forEach(options.locked ?? [], (relative) => fs.chmod(path.join(root, relative), 0o000), {
    concurrency: 1,
  });

  const untracked = options.untracked ?? [];

  const tracked = Array.appendAll(
    Array.filter(Record.keys(files), (relative) => !Array.contains(untracked, relative)),
    options.deleted ?? [],
  );

  const { findings, skipped } = yield* check({ root, tracked }, ["doc.md"]);

  return { findings: Array.map(findings, describeFinding), skipped };
});

// The same, answering each finding as a line.
const findingsIn = (files: Readonly<globalThis.Record<string, string>>, options: Fixture = {}) =>
  Effect.map(reportIn(files, options), ({ findings }) => findings);

describe("check", () => {
  it.layer(NodeServices.layer)((files) => {
    files.effect("passes a citation whose file holds the cited lines", () =>
      Effect.gen(function* () {
        const findings = yield* findingsIn({
          "doc.md": "It decides in `src/Decide.ts:3-5`, and `src/Decide.ts:5` returns.\n",
          "src/Decide.ts": lines(5),
        });

        expect(findings).toEqual([]);
      }),
    );

    files.effect("fails a citation that names no file", () =>
      Effect.gen(function* () {
        const findings = yield* findingsIn({ "doc.md": "Read `src/Gone.ts:4`.\n" });

        expect(findings).toEqual(["doc.md:1: src/Gone.ts:4 names no file"]);
      }),
    );

    files.effect("fails a citation of a tracked file the working tree no longer holds as naming no file", () =>
      Effect.gen(function* () {
        const findings = yield* findingsIn(
          { "doc.md": "Read `src/Gone.ts:4` and `:6`, then `Gone.ts:2`.\n" },
          { deleted: ["src/Gone.ts"] },
        );

        expect(findings).toEqual([
          "doc.md:1: src/Gone.ts:4 names no file",
          "doc.md:1: `:6` names no file",
          "doc.md:1: Gone.ts:2 names no file",
        ]);
      }),
    );

    files.effect("reads nothing from a tracked document the working tree no longer holds", () =>
      Effect.gen(function* () {
        const findings = yield* findingsIn({}, { deleted: ["doc.md"] });

        expect(findings).toEqual([]);
      }),
    );

    files.effect("fails a citation past the end of its file, and names the file's length", () =>
      Effect.gen(function* () {
        const findings = yield* findingsIn({ "doc.md": "\n\nRead `src/Short.ts:2-9`.\n", "src/Short.ts": lines(3) });

        expect(findings).toEqual(["doc.md:3: src/Short.ts:2-9 is past the end of a 3-line file"]);
      }),
    );

    files.effect("reads a bare `:N` against the file named closest before it in its paragraph", () =>
      Effect.gen(function* () {
        const findings = yield* findingsIn({
          "doc.md": "See `src/Long.ts:1`, then `src/Short.ts` (`:2`, `:7`).\n",
          "src/Long.ts": lines(20),
          "src/Short.ts": lines(3),
        });

        expect(findings).toEqual(["doc.md:1: `:7` is past the end of a 3-line file"]);
      }),
    );

    files.effect("reads no unquoted `:N`, such as a JSON value or a time", () =>
      Effect.gen(function* () {
        const findings = yield* findingsIn({
          "doc.md": 'Bound in `src/Short.ts` as `{"1w":45}`, at 12:32:18.\n',
          "src/Short.ts": lines(3),
        });

        expect(findings).toEqual([]);
      }),
    );

    files.effect("reads a short path beside the file named before it", () =>
      Effect.gen(function* () {
        const findings = yield* findingsIn({
          "doc.md": "From `pkg/src/http/Client.ts:1` to `http/Server.ts:4` and `Missing.ts:1`.\n",
          "pkg/src/http/Client.ts": lines(2),
          "pkg/src/http/Server.ts": lines(3),
        });

        expect(findings).toEqual([
          "doc.md:1: http/Server.ts:4 is past the end of a 3-line file",
          "doc.md:1: Missing.ts:1 names no file",
        ]);
      }),
    );

    files.effect("reads a path that starts with a package's name inside the installed package", () =>
      Effect.gen(function* () {
        const findings = yield* findingsIn(
          {
            "doc.md": "As `@scope/lib/dist/index.js:2` and `@scope/lib/dist/gone.js:1` say.\n",
            "node_modules/@scope/lib/dist/index.js": lines(1),
          },
          { untracked: ["node_modules/@scope/lib/dist/index.js"] },
        );

        expect(findings).toEqual([
          "doc.md:1: @scope/lib/dist/index.js:2 is past the end of a 1-line file",
          "doc.md:1: @scope/lib/dist/gone.js:1 names no file",
        ]);
      }),
    );

    files.effect("skips a citation into a source tree the installed package does not ship", () =>
      Effect.gen(function* () {
        const findings = yield* findingsIn(
          {
            "doc.md": "Upstream (`lib/src/index.ts:200`, then `routes/session.ts:9`).\n",
            "node_modules/lib/dist/index.js": lines(1),
          },
          { untracked: ["node_modules/lib/dist/index.js"] },
        );

        expect(findings).toEqual([]);
      }),
    );

    files.effect("skips a citation of another version, and reads one inside a named vendored repository", () =>
      Effect.gen(function* () {
        const findings = yield* findingsIn({
          "doc.md": "Once (`src/Short.ts:40` at beta.85), and (`packages/core/src/Run.ts:30` in `repos/upstream`).\n",
          "src/Short.ts": lines(3),
          "repos/upstream/packages/core/src/Run.ts": lines(4),
          "packages/core/src/Run.ts": lines(40),
        });

        expect(findings).toEqual(["doc.md:1: packages/core/src/Run.ts:30 is past the end of a 4-line file"]);
      }),
    );

    files.effect(
      "reads a path that starts with an installed package's name as a Pourover path when the package lacks it",
      () =>
        Effect.gen(function* () {
          const findings = yield* findingsIn(
            {
              "doc.md": "See `auth/Session.ts:99` and `auth/Gone.ts:4`, then `apps/x/Gone.ts:4`.\n",
              "apps/x/auth/Session.ts": lines(3),
              "node_modules/auth/dist/index.js": lines(1),
            },
            { untracked: ["node_modules/auth/dist/index.js"] },
          );

          expect(findings).toEqual([
            "doc.md:1: auth/Session.ts:99 is past the end of a 3-line file",
            "doc.md:1: auth/Gone.ts:4 names no file",
            "doc.md:1: apps/x/Gone.ts:4 names no file",
          ]);
        }),
    );

    files.effect("fails a path that climbs out of the checkout or starts at its root", () =>
      Effect.gen(function* () {
        const findings = yield* findingsIn(
          {
            "doc.md": "Read `../x.ts:1`.\n\nRead `/x.json:1`.\n\nRead `../src/x.ts:1`.\n\nRead `/src/x.json:1`.\n",
            "node_modules/lib/dist/index.js": lines(1),
          },
          { untracked: ["node_modules/lib/dist/index.js"] },
        );

        expect(findings).toEqual([
          "doc.md:1: ../x.ts:1 names no file",
          "doc.md:3: /x.json:1 names no file",
          "doc.md:5: ../src/x.ts:1 names no file",
          "doc.md:7: /src/x.json:1 names no file",
        ]);
      }),
    );

    files.effect("judges a citation pinned to the installed version, and skips one pinned to another", () =>
      Effect.gen(function* () {
        const installed = [
          "node_modules/lib/package.json",
          "node_modules/lib/dist/package.json",
          "node_modules/lib/dist/index.js",
          "node_modules/@scope/kit/package.json",
          "node_modules/@scope/kit/src/Host.ts",
        ];

        const { findings, skipped } = yield* reportIn(
          {
            "doc.md": Array.join(
              [
                "Now (`lib/dist/index.js:9` at 1.2.3), (`lib/dist/gone.js:1` at v1.2.3),",
                "(`lib/dist/index.js:1`, `:8` at 1.2.3) and (`@scope/kit/src/Host.ts:7` at beta.86).",
                "Then (`lib/dist/index.js:9` at 1.2.2), (`lib/dist/index.js:9` at `abcdef1`)",
                "and (`@scope/kit/src/Host.ts:7` and `:9` at beta.85).\n",
              ],
              "\n",
            ),
            "node_modules/lib/package.json": '{ "name": "lib", "version": "1.2.3" }',
            "node_modules/lib/dist/package.json": '{ "type": "module" }',
            "node_modules/lib/dist/index.js": lines(2),
            "node_modules/@scope/kit/package.json": '{ "name": "@scope/kit", "version": "2.0.0-beta.86" }',
            "node_modules/@scope/kit/src/Host.ts": lines(3),
          },
          { untracked: installed },
        );

        expect(findings).toEqual([
          "doc.md:1: lib/dist/index.js:9 is past the end of a 2-line file",
          "doc.md:1: lib/dist/gone.js:1 names no file",
          "doc.md:2: `:8` is past the end of a 2-line file",
          "doc.md:2: @scope/kit/src/Host.ts:7 is past the end of a 3-line file",
        ]);
        expect(skipped.pinned).toBe(4);
      }),
    );

    files.effect("reads a version later in the clause as no pin of the citation", () =>
      Effect.gen(function* () {
        const findings = yield* findingsIn({
          "doc.md": "The timer in `src/Short.ts:9` fires at 12.5 seconds.\n",
          "src/Short.ts": lines(3),
        });

        expect(findings).toEqual(["doc.md:1: src/Short.ts:9 is past the end of a 3-line file"]);
      }),
    );

    files.effect("fails a range that ends before it starts, and line 0", () =>
      Effect.gen(function* () {
        const findings = yield* findingsIn({
          "doc.md": "See `src/Short.ts:3-1` and `src/Short.ts:0`.\n",
          "src/Short.ts": lines(3),
        });

        expect(findings).toEqual([
          "doc.md:1: src/Short.ts:3-1 names no lines: lines count from 1, and a range ends at or after its start",
          "doc.md:1: src/Short.ts:0 names no lines: lines count from 1, and a range ends at or after its start",
        ]);
      }),
    );

    // Root reads a file whatever its mode, so the case cannot fail there.
    files.effect.skipIf(process.getuid?.() === 0)("fails with the read error when a cited file cannot be read", () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          reportIn({ "doc.md": "See `src/Locked.ts:1`.\n", "src/Locked.ts": lines(3) }, { locked: ["src/Locked.ts"] }),
        );

        expect(error.reason._tag).toBe("PermissionDenied");
        expect(error.message).toContain("FileSystem.readFile");
      }),
    );

    files.effect("fails a missing path under a tracked folder after a citation that is out of reach", () =>
      Effect.gen(function* () {
        const findings = yield* findingsIn(
          {
            "doc.md": "Upstream (`lib/src/index.ts:200`, then `routes/session.ts:9` and `pkg/Gone.ts:4`).\n",
            "pkg/Real.ts": lines(1),
            "node_modules/lib/dist/index.js": lines(1),
          },
          { untracked: ["node_modules/lib/dist/index.js"] },
        );

        expect(findings).toEqual(["doc.md:1: pkg/Gone.ts:4 names no file"]);
      }),
    );

    files.effect("fails a bare `:N` with no file named before it in its paragraph or list item", () =>
      Effect.gen(function* () {
        const findings = yield* findingsIn({
          "doc.md":
            "See `src/Short.ts:1`.\n\nIn another file (`:90`).\n\n- `src/Short.ts:2`\n- then `:80`\n\nOnce (`:70` at beta.85).\n",
          "src/Short.ts": lines(3),
        });

        expect(findings).toEqual([
          "doc.md:3: `:90` names no file before it in its paragraph",
          "doc.md:6: `:80` names no file before it in its paragraph",
          "doc.md:8: `:70` names no file before it in its paragraph",
        ]);
      }),
    );

    files.effect("skips a citation of another version at the end of a sentence", () =>
      Effect.gen(function* () {
        const findings = yield* findingsIn({
          "doc.md": "It was `src/Short.ts:40` at beta.85.\n\nOr `src/Short.ts:30` at abcdef1.\n",
          "src/Short.ts": lines(3),
        });

        expect(findings).toEqual([]);
      }),
    );

    files.effect("fails a short path that ends more than one tracked path, and names them", () =>
      Effect.gen(function* () {
        const findings = yield* findingsIn({
          "doc.md": "See `Short.ts:5`.\n",
          "a/Short.ts": lines(3),
          "b/Short.ts": lines(10),
        });

        expect(findings).toEqual([
          "doc.md:1: Short.ts:5 ends 2 tracked paths (a/Short.ts, b/Short.ts); name one in full",
        ]);
      }),
    );
  });
});

// A hook in a linked worktree exports GIT_DIR, which would send each git call to that repository instead.
const repositoryVariables = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"];

const withEnvironment = (variables: Readonly<globalThis.Record<string, string | undefined>>) =>
  Effect.acquireRelease(
    Effect.forEach(Record.toEntries(variables), ([name, value]) => Effect.sync(() => vi.stubEnv(name, value)), {
      discard: true,
      concurrency: 1,
    }),
    () => Effect.sync(() => vi.unstubAllEnvs()),
  );

const withoutRepositoryVariables = withEnvironment(
  Record.fromIterableWith(repositoryVariables, (name) => [name, undefined]),
);

const git = Effect.fn("git")(function* (root: string, args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const exitCode = yield* Effect.scoped(
    Effect.flatMap(spawner.spawn(ChildProcess.make("git", args, { cwd: root })), (handle) => handle.exitCode),
  );

  expect(exitCode).toBe(0);
});

describe("listTracked", () => {
  it.layer(NodeServices.layer)((files) => {
    files.effect("lists the checkout it is given, wherever the process runs, and marks a symbolic link", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();

        yield* withoutRepositoryVariables;
        yield* fs.makeDirectory(path.join(root, "docs"));
        yield* fs.writeFileString(path.join(root, "docs/guide.md"), lines(1));
        yield* fs.symlink("docs/guide.md", path.join(root, "LINK.md"));
        yield* git(root, ["init", "-q"]);
        yield* git(root, ["add", "."]);

        const entries = yield* listTracked(root);

        expect(entries).toEqual([
          { link: true, file: "LINK.md" },
          { link: false, file: "docs/guide.md" },
        ]);
      }),
    );

    files.effect("fails with git's exit code and message in a folder that is no checkout", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped();

        yield* withoutRepositoryVariables;

        const error = yield* Effect.flip(listTracked(root));

        // oxlint-disable-next-line effecttsgo/missed-pipeable-opportunity -- the pipe form drops the narrowing assertion
        assert(Schema.is(TrackedFilesUnavailable)(error));
        expect(error.exitCode).toBe(128);
        expect(error.message).toContain("not a git repository");
      }),
    );

    files.effect("fails when GIT_DIR names no repository", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();

        yield* withEnvironment({ GIT_DIR: path.join(root, "nonexistent") });

        const error = yield* Effect.flip(listTracked(root));

        // oxlint-disable-next-line effecttsgo/missed-pipeable-opportunity -- the pipe form drops the narrowing assertion
        assert(Schema.is(TrackedFilesUnavailable)(error));
        expect(error.exitCode).toBe(128);
        expect(error.message).toContain("not a git repository");
      }),
    );
  });
});
