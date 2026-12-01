import * as Array from "effect/Array";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- oxlint calls rule visitors synchronously, and Effect's Path is provided only through Path.layer, which needs an Effect runtime.
import * as NodePath from "node:path";

import { definePlugin, defineRule } from "@oxlint/plugins";
import type { Context, ESTree } from "@oxlint/plugins";

import { unwrap } from "./unwrap.ts";

type Node = ESTree.Node;

// What both runtime rules count as a test file: `no-manual-effect-runtime-in-tests` runs only on these by default, and
// `pourover-effect-runtime/sanctioned-run-sites` skips them, so the two split the files between them.
export const DEFAULT_FILE_PATTERNS = [
  globalThis.String.raw`\.(?:test|spec)\.[cm]?[jt]sx?$`,
  globalThis.String.raw`(?:^|/)(?:__tests__|test|tests)/`,
] as const;

const RUNNER_NAMES = new Set([
  "runCallback",
  "runCallbackWith",
  "runFork",
  "runForkWith",
  "runPromise",
  "runPromiseExit",
  "runPromiseExitWith",
  "runPromiseWith",
  "runSync",
  "runSyncExit",
  "runSyncExitWith",
  "runSyncWith",
  "runMain",
  "makeRunMain",
]);

const MODULE_MEMBERS = {
  ManagedRuntime: new Set(["make"]),
  Stream: new Set(["toAsyncIterable", "toAsyncIterableWith", "toReadableStream", "toReadableStreamWith"]),
} as const;

type ModuleName = keyof typeof MODULE_MEMBERS;

const MODULE_NAMES: ReadonlyArray<ModuleName> = ["ManagedRuntime", "Stream"];

const MODULE_SOURCES = new Map<string, ModuleName>([
  ["effect/ManagedRuntime", "ManagedRuntime"],
  ["effect/Stream", "Stream"],
]);

const BARREL_SOURCE = "effect";

const isModuleName = (name: string): name is ModuleName => Array.contains(MODULE_NAMES, name);

export const staticName = (node: Node): string | undefined => {
  if (node.type === "Identifier" || node.type === "PrivateIdentifier") {
    return node.name;
  }

  if (node.type === "Literal" && Predicate.isString(node.value)) {
    return node.value;
  }

  if (node.type === "TemplateLiteral" && node.expressions.length === 0 && node.quasis.length === 1) {
    return node.quasis[0]?.value.cooked ?? undefined;
  }

  return undefined;
};

const memberName = (node: ESTree.MemberExpression): string | undefined =>
  node.computed ? staticName(unwrap(node.property)) : staticName(node.property);

const importedName = (specifier: ESTree.ImportSpecifier): string | undefined => staticName(specifier.imported);

const importSource = (declaration: ESTree.ImportDeclaration): string => declaration.source.value;

const decodeOptions = Schema.decodeUnknownOption(
  Schema.Struct({ filePatterns: Schema.String.pipe(Schema.Array, Schema.optionalKey) }),
);

const compileFilePatterns = (options: Context["options"]): ReadonlyArray<RegExp> => {
  const [first] = options;

  const configured = Option.match(decodeOptions(first), {
    onNone: () => DEFAULT_FILE_PATTERNS,
    onSome: ({ filePatterns = DEFAULT_FILE_PATTERNS }) => filePatterns,
  });

  return Array.map(configured, (pattern) => new RegExp(pattern, "u"));
};

export const relativePosixPath = (context: Context): string => {
  const relative = NodePath.relative(context.cwd, context.filename);
  const path = String.startsWith("..")(relative) || NodePath.isAbsolute(relative) ? context.filename : relative;

  return Function.pipe(path, String.split(NodePath.sep), Array.join("/"));
};

const SUGGESTION =
  "return the Effect from it.effect(...) / it.live(...) and provide services with it.layer(...) or layer(...) from @effect/vitest";

export const noManualEffectRuntimeInTests = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow running Effects, building runtimes, or draining Streams by hand in test files; use @effect/vitest.",
    },
    messages: {
      runner: `\`{{name}}\` runs an Effect by hand. In tests, ${SUGGESTION}.`,
      runnerImport: `Importing \`{{name}}\` brings a manual Effect runner into a test. In tests, ${SUGGESTION}.`,
      runtime: `\`{{name}}\` builds an Effect runtime by hand. In tests, ${SUGGESTION}.`,
      stream: `\`{{name}}\` drains a Stream outside the test runtime. Consume it inside it.effect(...) with Stream.runCollect / Stream.runForEach instead.`,
    },
    schema: [
      {
        type: "object",
        properties: {
          filePatterns: {
            type: "array",
            items: { type: "string", minLength: 1 },
            minItems: 1,
            uniqueItems: true,
            description:
              "Regular expressions (source strings) matched against the cwd-relative, '/'-separated file path. The rule only runs on matching files.",
          },
        },
        additionalProperties: false,
      },
    ],
    defaultOptions: [{ filePatterns: [...DEFAULT_FILE_PATTERNS] }],
  },
  create(context) {
    const path = relativePosixPath(context);

    if (!Array.some(compileFilePatterns(context.options), (pattern) => pattern.test(path))) {
      return {};
    }

    const moduleAliases = new Map<string, ModuleName>(Array.map(MODULE_NAMES, (name) => [name, name]));
    const barrelAliases = new Set<string>();

    const resolveModule = (node: Node): ModuleName | undefined => {
      const target = unwrap(node);

      if (target.type === "Identifier") {
        return moduleAliases.get(target.name);
      }

      if (target.type === "MemberExpression") {
        const object = unwrap(target.object);
        const name = memberName(target);

        if (
          object.type === "Identifier" &&
          barrelAliases.has(object.name) &&
          name !== undefined &&
          isModuleName(name)
        ) {
          return name;
        }
      }

      return undefined;
    };

    const reportMember = (node: Node, owner: ModuleName | undefined, name: string): void => {
      const text = node.type === "MemberExpression" ? context.sourceCode.getText(node) : name;
      const label = text.length > 60 || String.includes("\n")(text) ? name : text;

      if (RUNNER_NAMES.has(name)) {
        context.report({ node, messageId: "runner", data: { name: label } });

        return;
      }

      if (owner !== undefined && MODULE_MEMBERS[owner].has(name)) {
        context.report({
          node,
          messageId: owner === "Stream" ? "stream" : "runtime",
          data: { name: label },
        });
      }
    };

    const collectImport = (declaration: ESTree.ImportDeclaration): void => {
      if (declaration.importKind === "type") {
        return;
      }

      const source = importSource(declaration);
      const sourceModule = MODULE_SOURCES.get(source);

      for (const specifier of declaration.specifiers) {
        if (specifier.type === "ImportNamespaceSpecifier" || specifier.type === "ImportDefaultSpecifier") {
          if (sourceModule !== undefined) {
            moduleAliases.set(specifier.local.name, sourceModule);
          }

          if (source === BARREL_SOURCE) {
            barrelAliases.add(specifier.local.name);
          }

          continue;
        }

        if (specifier.importKind === "type") {
          continue;
        }

        const name = importedName(specifier);

        if (name === undefined) {
          continue;
        }

        if (source === BARREL_SOURCE && isModuleName(name)) {
          moduleAliases.set(specifier.local.name, name);
          continue;
        }

        if (RUNNER_NAMES.has(name)) {
          context.report({ node: specifier, messageId: "runnerImport", data: { name } });
          continue;
        }

        if (sourceModule !== undefined && MODULE_MEMBERS[sourceModule].has(name)) {
          context.report({
            node: specifier,
            messageId: sourceModule === "Stream" ? "stream" : "runtime",
            data: { name: `${sourceModule}.${name}` },
          });
        }
      }
    };

    const checkPattern = (pattern: ESTree.ObjectPattern, init: Node | null | undefined): void => {
      const owner = init === null || init === undefined ? undefined : resolveModule(init);

      for (const property of pattern.properties) {
        if (property.type !== "Property") {
          continue;
        }

        const name = property.computed ? staticName(unwrap(property.key)) : staticName(property.key);

        if (name !== undefined) {
          reportMember(property.key, owner, name);
        }
      }
    };

    return {
      Program(program) {
        for (const statement of program.body) {
          if (statement.type === "ImportDeclaration") {
            collectImport(statement);
          }
        }
      },
      VariableDeclarator(node) {
        if (node.init === null) {
          return;
        }

        if (node.id.type === "Identifier") {
          const owner = resolveModule(node.init);

          if (owner !== undefined) {
            moduleAliases.set(node.id.name, owner);
          }

          const init = unwrap(node.init);

          if (init.type === "Identifier" && barrelAliases.has(init.name)) {
            barrelAliases.add(node.id.name);
          }

          return;
        }

        if (node.id.type === "ObjectPattern") {
          checkPattern(node.id, node.init);
        }
      },
      ObjectPattern(node) {
        if (node.parent.type === "VariableDeclarator" && node.parent.id === node) {
          return;
        }

        const init =
          node.parent.type === "AssignmentExpression" && node.parent.left === node ? node.parent.right : undefined;

        checkPattern(node, init);
      },
      MemberExpression(node) {
        const name = memberName(node);

        if (name === undefined) {
          return;
        }

        reportMember(node, resolveModule(node.object), name);
      },
    };
  },
});

// @public -- oxlint `jsPlugins` load this module's default export.
export default definePlugin({
  meta: { name: "pourover-effect-tests" },
  rules: {
    "no-manual-effect-runtime-in-tests": noManualEffectRuntimeInTests,
  },
});
