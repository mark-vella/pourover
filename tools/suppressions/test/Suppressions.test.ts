import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import * as Suppressions from "../src/Suppressions.ts";

// Spelled in two parts, so the Effect language service does not read this test's own source as a directive.
const EFFECT_DIRECTIVE = Array.join(["@effect", "diagnostics-next-line"], "-");

const decodeBudget = Schema.decodeUnknownEffect(Schema.fromJsonString(Suppressions.Budget));

const repositoryRoot = Effect.gen(function* () {
  const path = yield* Path.Path;

  return yield* path.fromFileUrl(new URL("../../../", import.meta.url));
});

const git = Effect.fn("git")(function* (root: string, args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const exitCode = yield* spawner
    .spawn(
      ChildProcess.make("git", args, {
        cwd: root,
        env: Suppressions.repositoryLocalEnvironment,
        extendEnv: true,
      }),
    )
    .pipe(
      Effect.flatMap((handle) => handle.exitCode),
      Effect.scoped,
    );

  expect(exitCode).toBe(0);
});

// A git checkout in a temporary folder holding `files`, each tracked.
const checkout = Effect.fn("checkout")(function* (files: Readonly<globalThis.Record<string, string>>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();

  yield* Effect.forEach(
    Record.toEntries(files),
    ([relative, content]) =>
      Effect.gen(function* () {
        yield* fs.makeDirectory(path.join(root, path.dirname(relative)), { recursive: true });
        yield* fs.writeFileString(path.join(root, relative), content);
      }),
    { concurrency: 1 },
  );

  yield* git(root, ["init", "-q"]);
  yield* git(root, ["add", "."]);

  return root;
});

describe("the suppression budget", () => {
  it.layer(NodeServices.layer)((files) => {
    files.effect(
      "holds the repository's count of each kind of directive",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* repositoryRoot;
          const text = yield* fs.readFileString(path.join(root, "tools/suppressions/budget.json"));

          const budget = yield* decodeBudget(text);
          const counted = yield* Suppressions.count({ root });

          expect(Suppressions.verdicts({ counts: counted, budget })).toStrictEqual([]);
        }),
      60_000,
    );
  });

  it("asks for a rise to be fixed and a fall to be written down", () => {
    const budget = {
      "apps/backend": { "oxlint-disable": 2, "@ts-expect-error": 1, "@effect-diagnostics": 0 },
      "tools/proof": { "oxlint-disable": 1, "@ts-expect-error": 0, "@effect-diagnostics": 0 },
    };

    const counts = {
      "apps/backend": { "oxlint-disable": 2, "@ts-expect-error": 1, "@effect-diagnostics": 0 },
      "packages/mail": { "oxlint-disable": 1, "@ts-expect-error": 0, "@effect-diagnostics": 0 },
    };

    expect(Suppressions.verdicts({ counts, budget })).toStrictEqual([
      "packages/mail: 1 oxlint-disable directives, 1 more than the 0 tools/suppressions/budget.json allows. Fix the finding in its rule's own terms rather than suppress it.",
      'tools/proof: 0 oxlint-disable directives, 1 fewer than the 1 tools/suppressions/budget.json allows. Lower its "oxlint-disable" there to 0, so the count cannot rise back.',
    ]);
  });
});

describe("count", () => {
  it.layer(NodeServices.layer)((files) => {
    files.effect("counts each kind of directive by workspace, and only in comments", () =>
      Effect.gen(function* () {
        const root = yield* checkout({
          "apps/backend/src/a.ts": String.stripMargin(`
          |// oxlint-disable-next-line no-console -- the CLI prints
          |console.log(1);
          |/* eslint-disable no-alert -- legacy */
          |export const prose = "// oxlint-disable-next-line inside a string";
          `),
          "apps/backend/test/a.test.ts": String.stripMargin(`
          |// @ts-expect-error -- the fixture breaks the type
          |export const n: number = "x";
          `),
          "tools/proof/src/b.ts": String.stripMargin(`
          |// ${EFFECT_DIRECTIVE} floatingEffect:off -- fired on purpose
          |export const b = 1;
          |// Never write oxlint-disable when a refactor will do.
          `),
          "scripts/c.mjs": String.stripMargin(`
          |// oxlint-disable-next-line no-console -- prints
          |console.log(1);
          `),
          "packages/ui/www/src/d.ts": String.stripMargin(`
          |// @ts-expect-error -- the fixture breaks the type
          |export const d: number = "x";
          `),
        });

        const counted = yield* Suppressions.count({ root });

        expect(counted).toStrictEqual({
          ".": { "oxlint-disable": 1, "@ts-expect-error": 0, "@effect-diagnostics": 0 },
          "apps/backend": { "oxlint-disable": 2, "@ts-expect-error": 1, "@effect-diagnostics": 0 },
          "packages/ui/www": { "oxlint-disable": 0, "@ts-expect-error": 1, "@effect-diagnostics": 0 },
          "tools/proof": { "oxlint-disable": 0, "@ts-expect-error": 0, "@effect-diagnostics": 1 },
        });
      }),
    );

    files.effect("counts an untracked file that git does not ignore, and skips vendored code", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        const directive = String.stripMargin(`
        |// oxlint-disable-next-line no-console -- prints
        |console.log(1);
        `);

        const root = yield* checkout({
          ".gitignore": "dist\n",
          "repos/effect/src/a.ts": directive,
          "tools/oxlint/anti-slop/rules/a.ts": directive,
          "packages/mail/src/kept.ts": "export const kept = 1;\n",
        });

        yield* fs.makeDirectory(path.join(root, "packages/mail/dist"), { recursive: true });
        yield* fs.writeFileString(path.join(root, "packages/mail/dist/built.js"), directive);
        yield* fs.writeFileString(path.join(root, "packages/mail/src/new.ts"), directive);

        const counted = yield* Suppressions.count({ root });

        expect(counted).toStrictEqual({
          "packages/mail": { "oxlint-disable": 1, "@ts-expect-error": 0, "@effect-diagnostics": 0 },
        });
      }),
    );

    files.effect("skips a tracked file the working tree has lost", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        const root = yield* checkout({
          "packages/mail/src/gone.ts": String.stripMargin(`
          |// oxlint-disable-next-line no-console -- prints
          |console.log(1);
          `),
        });

        yield* fs.remove(path.join(root, "packages/mail/src/gone.ts"));

        const counted = yield* Suppressions.count({ root });

        expect(counted).toStrictEqual({});
      }),
    );

    // Root stats a file whatever its folder's mode, so the case cannot fail there.
    files.effect.skipIf(process.getuid?.() === 0)("fails when a file cannot be stat'ed for a reason but absence", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        const root = yield* checkout({
          "packages/mail/src/locked/a.ts": String.stripMargin(`
          |// oxlint-disable-next-line no-console -- prints
          |console.log(1);
          `),
        });

        const locked = path.join(root, "packages/mail/src/locked");

        yield* fs.chmod(locked, 0o000);

        const error = yield* Suppressions.count({ root }).pipe(
          Effect.flip,
          Effect.ensuring(fs.chmod(locked, 0o755).pipe(Effect.orDie)),
        );

        expect(error._tag).toBe("PlatformError");
      }),
    );

    files.effect("refuses a negative budget", () =>
      decodeBudget(
        '{ "apps/backend": { "oxlint-disable": -1, "@ts-expect-error": 0, "@effect-diagnostics": 0 } }',
      ).pipe(
        Effect.flip,
        Effect.map((error) => {
          expect(error._tag).toBe("SchemaError");
        }),
      ),
    );

    files.effect("fails on a file it cannot parse rather than count it as none", () =>
      Suppressions.directivesIn({ file: "apps/backend/src/a.ts", source: "export const = ;\n" }).pipe(
        Effect.flip,
        Effect.map((error) => {
          expect(error._tag).toBe("SourceUnparsable");
        }),
      ),
    );
  });
});
