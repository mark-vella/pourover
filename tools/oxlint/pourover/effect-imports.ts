import * as Array from "effect/Array";
// Enforces the Effect repo's namespace import style: `import * as Effect from "effect/Effect"`.
// Derived from Effect's `effect/no-import-from-barrel-package` rule
// (https://github.com/Effect-TS/effect, packages/tools/oxc, MIT License).
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { definePlugin, defineRule } from "@oxlint/plugins";
import type { Context, ESTree } from "@oxlint/plugins";

type ImportSpecifierNode = ESTree.ImportDeclaration["specifiers"][number];

interface Options {
  readonly packages: ReadonlyArray<RegExp>;
  readonly ignore: ReadonlySet<string>;
  readonly allowTypeImports: boolean;
  readonly allowNamed: ReadonlyMap<string, ReadonlySet<string>>;
}

const DEFAULT_PACKAGES = ["^effect$", "^@effect/[^/]+$"];

// Package roots whose entrypoints export plain functions rather than modules.
const DEFAULT_IGNORE = ["@effect/vitest", "@effect/atom-react", "@effect/atom-solid", "@effect/atom-vue"];

// The Effect repo imports these helpers by name, e.g. `import { pipe } from "effect/Function"`.
const DEFAULT_ALLOW_NAMED: Record.ReadonlyRecord<string, ReadonlyArray<string>> = { "effect/Function": ["*"] };

const RawOptions = Schema.Struct({
  packages: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  ignore: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  allowTypeImports: Schema.optionalKey(Schema.Boolean),
  allowNamed: Schema.optionalKey(Schema.Record(Schema.String, Schema.Array(Schema.String))),
});

const decodeOptions = Schema.decodeUnknownOption(RawOptions);

const parseOptions = (options: Context["options"]): Options => {
  const [first] = options;

  const {
    packages = DEFAULT_PACKAGES,
    ignore = DEFAULT_IGNORE,
    allowTypeImports = true,
    allowNamed = DEFAULT_ALLOW_NAMED,
  } = Option.getOrElse(decodeOptions(first), (): typeof RawOptions.Type => ({}));

  return {
    packages: Array.map(packages, (pattern) => new RegExp(pattern, "u")),
    ignore: new Set(ignore),
    allowTypeImports,
    allowNamed: new Map(Array.map(Record.toEntries(allowNamed), ([source, names]) => [source, new Set(names)])),
  };
};

const splitSource = (source: string) => {
  const parts = String.split(source, "/");
  const rootLength = String.startsWith("@")(source) ? 2 : 1;

  return { root: Array.join(parts.slice(0, rootLength), "/"), last: parts.slice(rootLength).at(-1) };
};

const isPascalCase = (name: string): boolean => /^[A-Z]/u.test(name);

const exportedName = (node: ESTree.ImportSpecifier["imported"]): string =>
  node.type === "Identifier" ? node.name : node.value;

export const namespaceImports = defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description: 'Require `import * as X from "effect/X"` namespace imports for Effect packages.',
    },
    fixable: "code",
    messages: {
      barrelModule: 'Import the module directly: `import * as {{local}} from "{{source}}/{{name}}"`.',
      barrel: 'Do not import from the barrel "{{source}}"; use `import * as X from "{{source}}/X"`.',
      module: 'Use a namespace import: `import * as {{module}} from "{{source}}"`, then `{{module}}.{{name}}`.',
      reexport: 'Do not re-export from the barrel "{{source}}".',
    },
    schema: [
      {
        type: "object",
        properties: {
          packages: {
            type: "array",
            items: { type: "string" },
            description: "Regular expressions matched against the package root (`effect`, `@effect/sql-pg`, ...).",
          },
          ignore: {
            type: "array",
            items: { type: "string" },
            description: "Package roots whose entrypoints export plain functions and are exempt.",
          },
          allowTypeImports: {
            type: "boolean",
            description: "Allow `import type { X }` and inline `type X` specifiers.",
          },
          allowNamed: {
            type: "object",
            additionalProperties: { type: "array", items: { type: "string" } },
            description: 'Named value imports allowed per module path; "*" allows every name.',
          },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const options = parseOptions(context.options);

    const classify = (source: string): "barrel" | "module" | undefined => {
      const { root, last } = splitSource(source);

      if (options.ignore.has(root) || !Array.some(options.packages, (pattern) => pattern.test(root))) {
        return undefined;
      }

      return last !== undefined && isPascalCase(last) ? "module" : "barrel";
    };

    const isValueSpecifier = (specifier: ImportSpecifierNode): boolean =>
      !(options.allowTypeImports && specifier.type === "ImportSpecifier" && specifier.importKind === "type");

    const reportModuleImport = (source: string, specifiers: ReadonlyArray<ImportSpecifierNode>): void => {
      const allowed = options.allowNamed.get(source);
      const module = splitSource(source).last ?? "X";

      for (const specifier of specifiers) {
        if (specifier.type === "ImportNamespaceSpecifier") {
          continue;
        }

        const name = specifier.type === "ImportSpecifier" ? exportedName(specifier.imported) : "default";

        if (allowed !== undefined && (allowed.has("*") || allowed.has(name))) {
          continue;
        }

        context.report({ node: specifier, messageId: "module", data: { module, source, name } });
      }
    };

    const reportBarrelImport = (
      node: ESTree.ImportDeclaration,
      source: string,
      specifiers: ReadonlyArray<ImportSpecifierNode>,
    ): void => {
      // Effect barrels are generated as `export * as Module from "./Module.ts"`, so an import made only of
      // PascalCase value names can be rewritten to one namespace import per module.
      const named = Array.flatMap(specifiers, (specifier) => (specifier.type === "ImportSpecifier" ? [specifier] : []));

      const fixable =
        named.length > 0 &&
        named.length === node.specifiers.length &&
        Array.every(named, (specifier) => isPascalCase(exportedName(specifier.imported)));

      const text = context.sourceCode.getText(node);
      const quote = String.includes(`'${source}'`)(text) ? "'" : '"';
      const semi = Function.pipe(text, String.trimEnd, String.endsWith(";")) ? ";" : "";

      const replacement = Function.pipe(
        named,
        Array.map(
          (specifier) =>
            `import * as ${specifier.local.name} from ${quote}${source}/${exportedName(specifier.imported)}${quote}${semi}`,
        ),
        Array.join("\n"),
      );

      Array.forEach(specifiers, (specifier, index) => {
        const name = specifier.type === "ImportSpecifier" ? exportedName(specifier.imported) : undefined;

        const report =
          name !== undefined && isPascalCase(name)
            ? { node: specifier, messageId: "barrelModule", data: { local: specifier.local.name, source, name } }
            : { node: specifier, messageId: "barrel", data: { source } };

        if (fixable && index === 0) {
          context.report({ ...report, fix: (fixer) => fixer.replaceText(node, replacement) });
        } else {
          context.report(report);
        }
      });
    };

    return {
      ImportDeclaration(node) {
        const source = node.source.value;
        const kind = classify(source);

        if (kind === undefined) {
          return;
        }

        if (options.allowTypeImports && node.importKind === "type") {
          return;
        }

        const specifiers = Array.filter(node.specifiers, isValueSpecifier);

        if (kind === "module") {
          reportModuleImport(source, specifiers);
        } else {
          reportBarrelImport(node, source, specifiers);
        }
      },
      ExportNamedDeclaration(node) {
        if (node.source === null || node.exportKind === "type") {
          return;
        }

        if (classify(node.source.value) !== "barrel") {
          return;
        }

        context.report({ node, messageId: "reexport", data: { source: node.source.value } });
      },
      ExportAllDeclaration(node) {
        if (node.exportKind === "type") {
          return;
        }

        if (classify(node.source.value) !== "barrel") {
          return;
        }

        context.report({ node, messageId: "reexport", data: { source: node.source.value } });
      },
    };
  },
});

// @public -- oxlint `jsPlugins` load this module's default export.
export default definePlugin({
  meta: { name: "pourover-effect-imports" },
  rules: {
    "namespace-imports": namespaceImports,
  },
});
