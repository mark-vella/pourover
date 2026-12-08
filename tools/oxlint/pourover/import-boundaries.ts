import * as Array from "effect/Array";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- oxlint calls rule visitors synchronously, and Effect 4.2.1 offers Path and its file URL conversion only through Path.layer, which needs an Effect runtime.
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";

import { definePlugin, defineRule } from "@oxlint/plugins";
import type { Context, Definition, ESTree, RuleOptionsSchema, Visitor } from "@oxlint/plugins";

import { unwrap } from "./unwrap.ts";

type Kind = "package" | "infra" | "app" | "tool";

type Workspace = { readonly name: string; readonly directory: string; readonly kind: Kind };

type Direction = "packageImportsApp" | "appImportsInfra" | "appImportsApp";

type Crossing = { readonly messageId: Direction | "relativeIntoWorkspace"; readonly target: Workspace };

const OPTIONS_SCHEMA: RuleOptionsSchema = [
  {
    type: "object",
    properties: {
      workspaces: {
        type: "object",
        additionalProperties: { type: "string", minLength: 1 },
        description:
          'Workspace package names mapped to their directories, relative to the linter\'s working directory, such as `{ "@pourover/api": "packages/api" }`.',
      },
    },
    required: ["workspaces"],
    additionalProperties: false,
  },
];

const decodeOptions = Schema.decodeUnknownOption(
  Schema.Struct({ workspaces: Schema.Record(Schema.String, Schema.String) }),
);

const kindOf = (directory: string): Kind => {
  if (String.startsWith("packages/")(directory)) {
    return "package";
  }

  if (directory === "apps/infra") {
    return "infra";
  }

  return String.startsWith("apps/")(directory) ? "app" : "tool";
};

const configuredWorkspaces = (options: Context["options"]): ReadonlyArray<Workspace> => {
  const [first] = options;

  return Option.match(decodeOptions(first), {
    onNone: () => [],
    onSome: ({ workspaces }) =>
      Array.map(Record.toEntries(workspaces), ([name, directory]) => ({ name, directory, kind: kindOf(directory) })),
  });
};

const violation = (from: Workspace, to: Workspace): Direction | undefined => {
  if (from.directory === to.directory) {
    return undefined;
  }

  if (from.kind === "package" && (to.kind === "app" || to.kind === "infra")) {
    return "packageImportsApp";
  }

  if (from.kind === "app" && to.kind === "infra") {
    return "appImportsInfra";
  }

  return from.kind === "app" && to.kind === "app" ? "appImportsApp" : undefined;
};

const toPosix = (path: string): string => Function.pipe(path, String.split(NodePath.sep), Array.join("/"));

const isPath = (specifier: string): boolean =>
  specifier === "." ||
  specifier === ".." ||
  String.startsWith("./")(specifier) ||
  String.startsWith("../")(specifier) ||
  String.startsWith("/")(specifier);

const RUNTIME_SCHEMES = new Set(["node:", "cloudflare:"]);

const ENCODED_SEPARATOR = /%2f|%5c/i;

const loaderUrlOf = Option.liftThrowable(
  (filename: string, specifier: string): URL => new URL(specifier, NodeUrl.pathToFileURL(filename)),
);

const filePathOf = Option.liftThrowable((url: URL): string => NodeUrl.fileURLToPath(url));

const loaderPathOf = (filename: string, specifier: string): Option.Option<string> =>
  loaderUrlOf(filename, specifier).pipe(
    Option.filter(({ pathname }) => !ENCODED_SEPARATOR.test(pathname)),
    Option.flatMap(filePathOf),
  );

const destinationsOf = (context: Context, specifier: string): Option.Option<ReadonlyArray<string>> =>
  Option.map(loaderPathOf(context.filename, specifier), (loaded) =>
    Array.dedupe(
      Array.map([loaded, NodePath.resolve(NodePath.dirname(context.filename), specifier)], (path) =>
        toPosix(NodePath.relative(context.cwd, path)),
      ),
    ),
  );

const isWithin = (path: string, directory: string): boolean =>
  path === directory || String.startsWith(`${directory}/`)(path);

const packageNameOf = (specifier: string): string | undefined => {
  const [first, second] = String.split(specifier, "/");

  if (first === undefined || first === "") {
    return undefined;
  }

  if (!String.startsWith("@")(first)) {
    return first;
  }

  return second === undefined ? undefined : `${first}/${second}`;
};

const scopeOf = (name: string): string | undefined =>
  String.startsWith("@")(name) ? String.split(name, "/")[0] : undefined;

const staticSource = (node: ESTree.Node): string | undefined => {
  if (node.type === "Literal" && Predicate.isString(node.value)) {
    return node.value;
  }

  if (node.type === "TemplateLiteral" && node.expressions.length === 0 && node.quasis.length === 1) {
    return node.quasis[0]?.value.cooked ?? undefined;
  }

  return undefined;
};

const VALUE_DEFINITIONS = new Set<string>([
  "CatchClause",
  "ClassName",
  "FunctionName",
  "ImplicitGlobalVariable",
  "ImportBinding",
  "Parameter",
  "Variable",
]);

const isErased = (node: ESTree.Node | null): boolean =>
  node !== null && (("declare" in node && node.declare) || ("importKind" in node && node.importKind === "type"));

const bindsValue = ({ type, node, parent }: Definition): boolean =>
  VALUE_DEFINITIONS.has(type) && node.type !== "TSDeclareFunction" && !isErased(node) && !isErased(parent);

const resolvesToValue = (context: Context, identifier: ESTree.Node): boolean => {
  const reference = Array.findFirst(
    context.sourceCode.getScope(identifier).references,
    (candidate) => candidate.identifier === identifier,
  );

  return Option.exists(reference, ({ resolved }) => resolved !== null && Array.some(resolved.defs, bindsValue));
};

const PATH_RESOLUTION =
  "A path counts as crossing if it crosses as Node's ESM loader resolves it, as a URL against the importing file, or as the filesystem does. A path the loader cannot resolve to a file fails, such as one with an encoded `/` or `\\`, a malformed percent escape or a URL host.";

const UNRESOLVABLE =
  "`{{source}}` does not resolve to a file as Node's ESM loader reads it, a URL against the importing file. Spell the path plainly, without an encoded `/` or `\\`, a malformed percent escape or a host.";

const COVERAGE =
  "It checks `import`, `export … from`, `import()`, `typeof import()`, `require()` and `import x = require()` whose source, behind transparent TypeScript wrappers such as `as` or `satisfies`, is a string or a template without expressions. A `require` call counts behind the same wrappers unless its reference resolves to a function, class, variable, parameter, catch binding or value import that is not a `declare`. Every other resolution is checked as the loader: a type, an interface, a type-only import, a `declare`, an `enum`, a `namespace`, and no binding at all. Deliberately unchecked: sources computed from expressions, variables, constants, concatenation or interpolation; aliases or members of the loader, such as `const load = require`, `module.require`, `globalThis.require`, `createRequire` or `require.call`; and bundler or loader aliases. It guards against accidental crossings in ordinary code, not deliberate evasion.";

type ModuleSource = { readonly node: ESTree.Node; readonly source: string };

const moduleSources = (context: Context, check: (moduleSource: ModuleSource) => void): Visitor => {
  const decode = (expression: ESTree.Node): void => {
    const node = unwrap(expression);
    const source = staticSource(node);

    if (source !== undefined) {
      check({ node, source });
    }
  };

  return {
    ImportDeclaration: (node) => decode(node.source),
    ExportNamedDeclaration: (node) => {
      if (node.source !== null) {
        decode(node.source);
      }
    },
    ExportAllDeclaration: (node) => decode(node.source),
    ImportExpression: (node) => decode(node.source),
    TSImportType: (node) => decode(node.source),
    TSExternalModuleReference: (node) => decode(node.expression),
    CallExpression: (node) => {
      const callee = unwrap(node.callee);
      const [argument] = node.arguments;

      if (
        callee.type === "Identifier" &&
        callee.name === "require" &&
        argument !== undefined &&
        argument.type !== "SpreadElement" &&
        !resolvesToValue(context, callee)
      ) {
        decode(argument);
      }
    },
  };
};

export const dependencyDirection = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: `Enforce the monorepo's import directions: packages never import apps, apps never import another app, only apps/infra composes apps, and another workspace is imported by its package name. ${COVERAGE} ${PATH_RESOLUTION} A source that is not a path but parses as a URL, as Node's ESM resolver reads it, must use the \`node:\` or \`cloudflare:\` scheme; every other scheme fails, \`file:\`, \`data:\` and \`https:\` included.`,
    },
    messages: {
      packageImportsApp:
        "`{{source}}` reaches {{target}}. Packages model the work and must not import apps; move the shared code into a package.",
      appImportsInfra:
        "`{{source}}` reaches apps/infra. Only apps/infra composes deployment, so apps must not import it.",
      appImportsApp:
        "`{{source}}` reaches {{target}}. Apps import contracts from packages, never another app; only apps/infra composes apps.",
      relativeIntoWorkspace:
        "`{{source}}` reaches into {{target}} by a relative path. Import it through its package name, `{{name}}`, so the package's exports and the importer's import rules apply.",
      urlImport:
        "`{{source}}` is a URL import. Import another workspace by package name and your own files by relative path.",
      unresolvable: UNRESOLVABLE,
      unknownWorkspace:
        "`{{source}}` names `{{name}}`, which the rule's `workspaces` option does not map. Add it and its directory to the option in the root .oxlintrc.json.",
    },
    schema: OPTIONS_SCHEMA,
  },
  create(context) {
    const workspaces = configuredWorkspaces(context.options);

    const deepestFirst = [...workspaces].sort((a, b) => b.directory.length - a.directory.length);

    const workspaceAt = (path: string): Option.Option<Workspace> =>
      Array.findFirst(deepestFirst, ({ directory }) => isWithin(path, directory));

    const importerAt = workspaceAt(toPosix(NodePath.relative(context.cwd, context.filename)));

    if (Option.isNone(importerAt)) {
      return {};
    }

    const importer = importerAt.value;

    const byName = new Map(Array.map(workspaces, (workspace) => [workspace.name, workspace]));
    const scopes = new Set(Array.getSomes(Array.map(workspaces, ({ name }) => Option.fromUndefinedOr(scopeOf(name)))));

    const crossingOf = (target: Workspace, isRelativePath: boolean): Option.Option<Crossing> => {
      const messageId: Crossing["messageId"] | undefined =
        violation(importer, target) ??
        (isRelativePath && target.directory !== importer.directory ? "relativeIntoWorkspace" : undefined);

      return messageId === undefined ? Option.none() : Option.some({ messageId, target });
    };

    const report = (node: ESTree.Node, source: string, { messageId, target }: Crossing): void =>
      context.report({ node, messageId, data: { source, target: target.directory, name: target.name } });

    // Classify in Node's ESM resolver order: a path, then a URL, then a bare package.
    const check = ({ node, source }: ModuleSource): void => {
      if (isPath(source)) {
        const destinations = destinationsOf(context, source);

        if (Option.isNone(destinations)) {
          context.report({ node, messageId: "unresolvable", data: { source } });

          return;
        }

        const crossing = Array.findFirst(destinations.value, (path) =>
          Option.flatMap(workspaceAt(path), (target) => crossingOf(target, true)),
        );

        if (Option.isSome(crossing)) {
          report(node, source, crossing.value);
        }

        return;
      }

      const url = URL.parse(source);

      if (url !== null) {
        if (!RUNTIME_SCHEMES.has(url.protocol)) {
          context.report({ node, messageId: "urlImport", data: { source } });
        }

        return;
      }

      const name = packageNameOf(source);

      if (name === undefined) {
        return;
      }

      const target = byName.get(name);

      if (target !== undefined) {
        const crossing = crossingOf(target, false);

        if (Option.isSome(crossing)) {
          report(node, source, crossing.value);
        }

        return;
      }

      const scope = scopeOf(name);

      if (scope !== undefined && scopes.has(scope)) {
        context.report({ node, messageId: "unknownWorkspace", data: { source, name } });
      }
    };

    return moduleSources(context, check);
  },
});

const decodeDirectory = Schema.decodeUnknownOption(Schema.Struct({ directory: Schema.String }));

export const localImportsWithin = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: `Keep every import by file path, relative or absolute, inside one directory, judged by the path it resolves to rather than its spelling. ${COVERAGE} ${PATH_RESOLUTION}`,
    },
    messages: {
      outside:
        "`{{source}}` resolves to {{target}}, outside {{directory}}. This module may only import local modules beneath {{directory}}.",
      unresolvable: UNRESOLVABLE,
    },
    schema: [
      {
        type: "object",
        properties: {
          directory: {
            type: "string",
            minLength: 1,
            description:
              "The directory every path import must resolve beneath, relative to the linter's working directory, such as `packages/auth/src/roles`.",
          },
        },
        required: ["directory"],
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const [first] = context.options;

    return Option.match(decodeDirectory(first), {
      onNone: () => ({}),
      onSome: ({ directory }) =>
        moduleSources(context, ({ node, source }) => {
          if (!isPath(source)) {
            return;
          }

          const destinations = destinationsOf(context, source);

          if (Option.isNone(destinations)) {
            context.report({ node, messageId: "unresolvable", data: { source } });

            return;
          }

          const target = Array.findFirst(destinations.value, (path) => !isWithin(path, directory));

          if (Option.isSome(target)) {
            context.report({ node, messageId: "outside", data: { source, target: target.value, directory } });
          }
        }),
    });
  },
});

const decodeAllowlist = Schema.decodeUnknownOption(
  Schema.Struct({
    allow: Schema.Array(Schema.String),
    deny: Schema.Array(Schema.String).pipe(Schema.optional),
    message: Schema.String,
  }),
);

const matches = (source: string, entries: ReadonlyArray<string>): boolean =>
  Array.some(entries, (entry) =>
    String.endsWith("/**")(entry) ? String.startsWith(String.slice(0, -2)(entry))(source) : source === entry,
  );

export const allowedPackages = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: `Allow only the listed package imports, less the denied ones. Path imports are left to dependency-direction and local-imports-within. ${COVERAGE}`,
    },
    messages: {
      notAllowed: "`{{source}}` is not an allowed import here. {{message}}",
    },
    schema: [
      {
        type: "object",
        properties: {
          allow: {
            type: "array",
            items: { type: "string", minLength: 1 },
            description:
              "Allowed import specifiers. An entry matches itself; an entry ending in `/**` matches every specifier beneath it, such as `effect/**` for `effect/Schema`.",
          },
          deny: {
            type: "array",
            items: { type: "string", minLength: 1 },
            description:
              "Import specifiers refused even when an `allow` entry matches them, matched as `allow` is, such as `effect/ui/testing/**` beside `effect/**`.",
          },
          message: {
            type: "string",
            minLength: 1,
            description: "Why only these imports are allowed, appended to the diagnostic.",
          },
        },
        required: ["allow", "message"],
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const [first] = context.options;

    return Option.match(decodeAllowlist(first), {
      onNone: () => ({}),
      onSome: ({ allow, deny = [], message }) =>
        moduleSources(context, ({ node, source }) => {
          if (isPath(source) || (matches(source, allow) && !matches(source, deny))) {
            return;
          }

          context.report({ node, messageId: "notAllowed", data: { source, message } });
        }),
    });
  },
});

// @public -- oxlint `jsPlugins` load this module's default export.
export default definePlugin({
  meta: { name: "pourover-import-boundaries" },
  rules: {
    "allowed-packages": allowedPackages,
    "dependency-direction": dependencyDirection,
    "local-imports-within": localImportsWithin,
  },
});
