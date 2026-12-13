import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { Budget, count, directivesIn, repositoryLocalEnvironment, verdicts } from "../src/Suppressions.ts";

// Spelled in two parts, so the Effect language service does not read this test's own source as a directive.
const EFFECT_DIRECTIVE = Array.join(["@effect", "diagnostics-next-line"], "-");

const decodeBudget = Schema.decodeUnknownEffect(Schema.fromJsonString(Budget));

const repositoryRoot = Effect.fnUntraced(function* () {
  const path = yield* Path.Path;

  return yield* path.fromFileUrl(new URL("../../../", import.meta.url));
});

const git = Effect.fn("git")(function* (root: string, args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const exitCode = yield* Effect.scoped(
    Effect.flatMap(
      spawner.spawn(
        ChildProcess.make("git", args, {
          cwd: root,
          env: repositoryLocalEnvironment,
          extendEnv: true,
        }),
      ),
      (handle) => handle.exitCode,
    ),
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
      Effect.andThen(fs.makeDirectory(path.join(root, path.dirname(relative)), { recursive: true }), () =>
        fs.writeFileString(path.join(root, relative), content),
      ),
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
          const root = yield* repositoryRoot();
          const text = yield* fs.readFileString(path.join(root, "tools/suppressions/budget.json"));

          const budget = yield* decodeBudget(text);
          const counted = yield* count({ root });

          expect(verdicts({ counts: counted, budget })).toStrictEqual([]);
        }),
      60_000,
    );

    files.effect("asks for a rise to be fixed and a fall to be written down", () =>
      Effect.sync(() => {
        const budget = {
          "apps/backend": { "oxlint-disable": 2, "@ts-expect-error": 1, "@effect-diagnostics": 0 },
          "tools/proof": { "oxlint-disable": 1, "@ts-expect-error": 0, "@effect-diagnostics": 0 },
        };

        const counts = {
          "apps/backend": { "oxlint-disable": 2, "@ts-expect-error": 1, "@effect-diagnostics": 0 },
          "packages/mail": { "oxlint-disable": 1, "@ts-expect-error": 0, "@effect-diagnostics": 0 },
        };

        expect(verdicts({ counts, budget })).toStrictEqual([
          "packages/mail: 1 oxlint-disable directives, 1 more than the 0 tools/suppressions/budget.json allows. Fix the finding in its rule's own terms rather than suppress it.",
          'tools/proof: 0 oxlint-disable directives, 1 fewer than the 1 tools/suppressions/budget.json allows. Lower its "oxlint-disable" there to 0, so the count cannot rise back.',
        ]);
      }),
    );
  });
});

describe("count", () => {
  it.layer(NodeServices.layer)((files) => {
    files.effect("counts each kind of directive by workspace, and only in comments", () =>
      Effect.gen(function* () {
        const root = yield* checkout({
          "apps/backend/src/a.ts":
            '// oxlint-disable-next-line no-console -- the CLI prints\nconsole.log(1);\n/* eslint-disable no-alert -- legacy */\nexport const prose = "// oxlint-disable-next-line inside a string";\n',
          "apps/backend/test/a.test.ts":
            '// @ts-expect-error -- the fixture breaks the type\nexport const n: number = "x";\n',
          "tools/proof/src/b.ts": `// ${EFFECT_DIRECTIVE} floatingEffect:off -- fired on purpose\nexport const b = 1;\n// Never write oxlint-disable when a refactor will do.\n`,
          "scripts/c.mjs": "// oxlint-disable-next-line no-console -- prints\nconsole.log(1);\n",
          "packages/ui/www/src/d.ts":
            '// @ts-expect-error -- the fixture breaks the type\nexport const d: number = "x";\n',
        });

        const counted = yield* count({ root });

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
        const directive = "// oxlint-disable-next-line no-console -- prints\nconsole.log(1);\n";

        const root = yield* checkout({
          ".gitignore": "dist\n",
          "repos/effect/src/a.ts": directive,
          "tools/oxlint/anti-slop/rules/a.ts": directive,
          "packages/mail/src/kept.ts": "export const kept = 1;\n",
        });

        yield* fs.makeDirectory(path.join(root, "packages/mail/dist"), { recursive: true });
        yield* fs.writeFileString(path.join(root, "packages/mail/dist/built.js"), directive);
        yield* fs.writeFileString(path.join(root, "packages/mail/src/new.ts"), directive);

        const counted = yield* count({ root });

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
          "packages/mail/src/gone.ts": "// oxlint-disable-next-line no-console -- prints\nconsole.log(1);\n",
        });

        yield* fs.remove(path.join(root, "packages/mail/src/gone.ts"));

        const counted = yield* count({ root });

        expect(counted).toStrictEqual({});
      }),
    );

    // Root stats a file whatever its folder's mode, so the case cannot fail there.
    files.effect.skipIf(process.getuid?.() === 0)("fails when a file cannot be stat'ed for a reason but absence", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        const root = yield* checkout({
          "packages/mail/src/locked/a.ts": "// oxlint-disable-next-line no-console -- prints\nconsole.log(1);\n",
        });

        const locked = path.join(root, "packages/mail/src/locked");

        yield* fs.chmod(locked, 0o000);

        const error = yield* Effect.flip(count({ root })).pipe(Effect.ensuring(Effect.orDie(fs.chmod(locked, 0o755))));

        expect(error._tag).toBe("PlatformError");
      }),
    );

    files.effect("refuses a negative budget", () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          decodeBudget('{ "apps/backend": { "oxlint-disable": -1, "@ts-expect-error": 0, "@effect-diagnostics": 0 } }'),
        );

        expect(error._tag).toBe("SchemaError");
      }),
    );

    files.effect("fails on a file it cannot parse rather than count it as none", () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(directivesIn({ file: "apps/backend/src/a.ts", source: "export const = ;\n" }));

        expect(error._tag).toBe("SourceUnparsable");
      }),
    );
  });
});
