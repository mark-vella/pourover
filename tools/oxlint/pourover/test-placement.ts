import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { definePlugin, defineRule } from "@oxlint/plugins";
import type { RuleOptionsSchema } from "@oxlint/plugins";

const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;

const patterns = (description: string) => ({
  type: "array",
  items: { type: "string", minLength: 1 },
  uniqueItems: true,
  description,
});

const SCHEMA: RuleOptionsSchema = [
  {
    type: "object",
    properties: {
      workspaces: patterns(
        "The workspace folders, as `pnpm-workspace.yaml` lists them, such as `apps/*`. `*` matches within one path segment, and the deepest pattern that matches a file names its workspace, so `packages/ui/*` wins over `packages/*`.",
      ),
      testsInSrc: patterns(
        "The workspaces whose tests live under `src/` instead of `test/`, such as `apps/www-*`. Same pattern form.",
      ),
    },
    required: ["workspaces"],
    additionalProperties: false,
  },
];

const decodeOptions = Schema.decodeUnknownOption(
  Schema.Struct({
    workspaces: Schema.Array(Schema.String),
    testsInSrc: Schema.String.pipe(Schema.Array, Schema.withDecodingDefaultKey(Effect.succeed([]))),
  }),
);

type Pattern = ReadonlyArray<RegExp>;

const escaped = (text: string): string => String.replace(text, /[.+?^${}()|[\]\\]/gu, globalThis.String.raw`\$&`);

// One regular expression per segment, so `apps/www-*` matches the folder `apps/www-app` and nothing deeper.
const compile = (pattern: string): Pattern =>
  Function.pipe(
    pattern,
    String.split("/"),
    Array.map(
      (segment) =>
        new RegExp(`^${Function.pipe(segment, String.split("*"), Array.map(escaped), Array.join("[^/]*"))}$`, "u"),
    ),
  );

const toPosix = (path: string): string => String.replaceAll(path, "\\", "/");

// The linted file's path from the directory oxlint runs in, `/`-separated, without a leading `./`, or none for an
// absolute path outside it, which no workspace pattern can place.
const relativePath = (cwd: string, filename: string): Option.Option<string> => {
  const root = toPosix(cwd);
  const file = toPosix(filename);
  const prefix = String.endsWith(root, "/") ? root : `${root}/`;

  if (String.startsWith(file, prefix)) {
    return Option.some(String.slice(file, prefix.length));
  }

  if (String.startsWith(file, "/") || /^[A-Za-z]:\//u.test(file)) {
    return Option.none();
  }

  return Option.some(String.startsWith(file, "./") ? String.slice(file, 2) : file);
};

const matches = (pattern: Pattern, segments: ReadonlyArray<string>): boolean =>
  segments.length > pattern.length &&
  Array.every(pattern, (segment, index) => Option.exists(Array.get(segments, index), (name) => segment.test(name)));

/** Oxlint rule requiring test files to live in their workspace's `test/` folder (or `src/` when listed in `testsInSrc`). */
export const inTestFolder = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep a test file, a name ending `.test` or `.spec` with a JavaScript or TypeScript extension, in its workspace's `test/` folder, or in its `src/` folder for a workspace `testsInSrc` names. A path check from the directory oxlint runs in, which must be the repository root, as `pnpm lint` runs it; a file outside that directory is not judged, and from a workspace's own folder every test reads as outside every workspace. It cannot see a test file oxlint is not given, such as the vendored suites beside their rules under `tools/oxlint/anti-slop/`, a folder lint ignores, a file under `test/` that is not named as a test and is never run, or a test whose name the workspace's runner does not read, such as a `.spec.ts` where Vitest includes only `*.test.ts`, or a test in a `test/` subfolder that no script of the workspace runs, such as one outside `apps/infra`'s listed suites. Whether a test sits at the path of the module it tests stays a review rule.",
    },
    messages: {
      misplaced:
        '`{{file}}` is a test file outside `{{folder}}/`. A workspace\'s runner reads only its own test folder, so a test elsewhere may never run, and AGENTS.md ("File naming") keeps every test there. Fix: move it under `{{folder}}/`.',
      outside:
        "`{{file}}` is a test file outside every workspace, so no workspace's runner reads it. Fix: move it under the `test/` folder of the workspace it tests.",
    },
    schema: SCHEMA,
  },
  create(context) {
    return Option.match(decodeOptions(context.options[0]), {
      onNone: () => ({}),
      onSome: (parsed) => {
        const maybeRelative = relativePath(context.cwd, context.filename);

        if (Option.isNone(maybeRelative) || !TEST_FILE.test(maybeRelative.value)) {
          return {};
        }

        const relative = maybeRelative.value;
        const segments = String.split(relative, "/");

        const maybeWorkspace = Function.pipe(
          parsed.workspaces,
          Array.map(compile),
          Array.filter((pattern) => matches(pattern, segments)),
          Array.sort(Order.flip(Order.mapInput(Order.Number, (pattern: Pattern) => pattern.length))),
          Array.head,
          Option.map((pattern) => Array.take(segments, pattern.length)),
        );

        return {
          Program(node) {
            Option.match(maybeWorkspace, {
              onNone: () => {
                context.report({ node, messageId: "outside", data: { file: relative } });
              },
              onSome: (root) => {
                const inSrc = Array.some(parsed.testsInSrc, (pattern) => matches(compile(pattern), segments));
                const folder = Array.join([...root, inSrc ? "src" : "test"], "/");

                if (!String.startsWith(relative, `${folder}/`)) {
                  context.report({ node, messageId: "misplaced", data: { file: relative, folder } });
                }
              },
            });
          },
        };
      },
    });
  },
});

/** Oxlint plugin registering Pourover's test-file placement rule. */
// @public -- oxlint `jsPlugins` load this module's default export.
export default definePlugin({
  meta: { name: "pourover-test-placement" },
  rules: { "in-test-folder": inTestFolder },
});
