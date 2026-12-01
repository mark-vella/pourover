import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { definePlugin, defineRule } from "@oxlint/plugins";
import type { Context, ESTree } from "@oxlint/plugins";

import { isFileAt } from "./domain-hosting.ts";
import { effectNamespaces, resolvesToImport } from "./effect-namespace.ts";
import { DEFAULT_FILE_PATTERNS, relativePosixPath, staticName } from "./effect-tests.ts";
import { unwrap } from "./unwrap.ts";

// Every `run*` export of `effect/Effect` at the pin, `runFork` to `runSyncExitWith`, and any later one.
const RUNNER = /^run[A-Z]/u;

const decodeOptions = Schema.decodeUnknownOption(
  Schema.Struct({ allowed: Schema.String.pipe(Schema.Array, Schema.optionalKey) }),
);

const allowedFiles = (options: Context["options"]): ReadonlyArray<string> => {
  const [first] = options;

  return Option.match(decodeOptions(first), {
    onNone: () => [],
    onSome: ({ allowed = [] }) => allowed,
  });
};

const isTestFile = (path: string): boolean =>
  Array.some(DEFAULT_FILE_PATTERNS, (pattern) => new RegExp(pattern, "u").test(path));

// `x.name`, `{ name }`, `x["name"]` and ``x[`name`]`` give "name"; any other computed key gives none.
const staticKey = (node: ESTree.Node, computed: boolean): string | undefined => {
  const key = unwrap(node);

  return computed && key.type === "Identifier" ? undefined : staticName(key);
};

export const sanctionedRunSites = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        'Disallow `Effect.run*` outside tests, except in the files its `allowed` option lists, the foreign-callback adapters AGENTS.md\'s departure "Effects run from Better Auth and Vitest callbacks" names. Each entry is a `/`-separated path relative to the repository root, and a file matches when its path is the entry or ends with `/` and the entry, as `pourover-domain-hosting/single-host` matches its `host`, so the match does not depend on the directory oxlint runs in. It reports a member `run…` of a namespace import of `effect/Effect`, under any local name, whose key is an identifier, a string literal or a template literal without expressions (`Effect.runPromise`, `Fx.runSync`, `Effect["runFork"]`, ``Effect[`runSync`]``), called or not, and the same member destructured from it in a declaration or an assignment (`const { runPromise } = Effect`, `({ runFork } = Effect)`). A parameter or local named like the import is not the import, so its members are not reported. It skips the files `pourover-effect-tests/no-manual-effect-runtime-in-tests` checks by default: a `.test.` or `.spec.` file and any file under a `test`, `tests` or `__tests__` folder. It does not see a named import (`import { runPromise } from "effect/Effect"`, which `effecttsgo/prefer-namespace-import` refuses), the `effect` barrel (`Effect.Effect.runPromise`), a namespace aliased through a variable (`const E = Effect`) or passed to a function, a computed member built at run time (`Effect[name]`), a nested or rest pattern (`const { ...all } = Effect`), a runtime\'s own methods (`ManagedRuntime.make(…).runPromise`, `Runtime` functions) or a re-export from another module. Its message names the member as `Effect.<member>` whatever the local name.',
    },
    messages: {
      unsanctioned:
        "`{{name}}` runs an Effect outside the runtime. Yield the effect instead. Only a foreign callback that runs outside every Effect may run one: list the file in this rule's `allowed` option and in AGENTS.md's departure \"Effects run from Better Auth and Vitest callbacks\", with its reason and what pins it.",
    },
    schema: [
      {
        type: "object",
        properties: {
          allowed: {
            type: "array",
            items: { type: "string", minLength: 1 },
            uniqueItems: true,
            description:
              "Files that may run an Effect, '/'-separated and relative to the repository root. A file matches an entry it equals or ends with after a '/'.",
          },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const path = relativePosixPath(context);

    if (isTestFile(path) || Array.some(allowedFiles(context.options), (entry) => isFileAt(context.filename, entry))) {
      return {};
    }

    let names: ReadonlySet<string> = new Set();

    const isEffect = (node: ESTree.Node): boolean => {
      const target = unwrap(node);

      return target.type === "Identifier" && names.has(target.name) && resolvesToImport(context, target);
    };

    const check = (node: ESTree.Node, name: string | undefined): void => {
      if (name !== undefined && RUNNER.test(name)) {
        context.report({ node, messageId: "unsanctioned", data: { name: `Effect.${name}` } });
      }
    };

    // `const { runPromise } = Effect` and `({ runFork } = Effect)` take a runner as surely as `Effect.runPromise`.
    const checkPattern = (pattern: ESTree.Node): void => {
      if (pattern.type !== "ObjectPattern") {
        return;
      }

      for (const property of pattern.properties) {
        if (property.type === "Property") {
          check(property.key, staticKey(property.key, property.computed));
        }
      }
    };

    return {
      Program(program) {
        names = effectNamespaces(program);
      },
      MemberExpression(node) {
        if (isEffect(node.object)) {
          check(node, staticKey(node.property, node.computed));
        }
      },
      VariableDeclarator(node) {
        if (node.init !== null && isEffect(node.init)) {
          checkPattern(node.id);
        }
      },
      AssignmentExpression(node) {
        if (isEffect(node.right)) {
          checkPattern(node.left);
        }
      },
    };
  },
});

// @public -- oxlint `jsPlugins` load this module's default export.
export default definePlugin({
  meta: { name: "pourover-effect-runtime" },
  rules: { "sanctioned-run-sites": sanctionedRunSites },
});
