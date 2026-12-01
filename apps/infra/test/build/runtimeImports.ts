import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as String from "effect/String";
import { type Argument, type ImportOrExportKind, Visitor, parseSync } from "oxc-parser";

// A specifier written as a string literal, or as a template literal without expressions.
const literalSpecifier = (argument: Argument | undefined): Option.Option<string> => {
  if (argument?.type === "Literal" && Predicate.isString(argument.value)) {
    return Option.some(argument.value);
  }

  if (argument?.type === "TemplateLiteral" && Array.isReadonlyArrayEmpty(argument.expressions)) {
    return Option.flatMap(Array.head(argument.quasis), ({ value }) => Option.fromNullishOr(value.cooked));
  }

  return Option.none();
};

const isValue = (kind: ImportOrExportKind | undefined) => kind !== "type";

const scriptExtensions = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

// The specifiers a module loads at runtime, read from its parsed source: every import and export declaration with a
// source, `import x = require(…)`, and `import(…)` and `require(…)` with a literal specifier. A declaration the parser
// marks as type-only, `import type` or `export type`, loads nothing. One whose bindings are all inline types,
// `import { type X } from`, still loads its module: under `verbatimModuleSyntax` both bundlers keep it as `import "…"`
// (measured), and ship that module's code unless its package declares `"sideEffects": false`. Only a script is
// parsed, by the extension of its path without any `?query`; a JSON, CSS or other asset module loads nothing. A script
// that does not parse gives the parser's messages instead.
export const runtimeImports = (path: string, source: string) => {
  const file = Array.headNonEmpty(String.split(path, "?"));

  if (!Array.some(scriptExtensions, (extension) => String.endsWith(extension)(file))) {
    return Result.succeed(Array.empty<string>());
  }

  const parsed = parseSync(file, source);

  if (Array.isReadonlyArrayNonEmpty(parsed.errors)) {
    return Result.fail(Array.map(parsed.errors, ({ message }) => message));
  }

  // The Visitor API is synchronous and returns nothing, so its callbacks append here.
  let specifiers: ReadonlyArray<string> = [];

  const add = (specifier: Option.Option<string>) => {
    specifiers = Array.appendAll(specifiers, Array.fromOption(specifier));
  };

  new Visitor({
    ImportDeclaration: (node) => add(isValue(node.importKind) ? Option.some(node.source.value) : Option.none()),
    ExportNamedDeclaration: (node) =>
      add(node.source !== null && isValue(node.exportKind) ? Option.some(node.source.value) : Option.none()),
    ExportAllDeclaration: (node) => add(isValue(node.exportKind) ? Option.some(node.source.value) : Option.none()),
    TSImportEqualsDeclaration: (node) =>
      add(
        node.moduleReference.type === "TSExternalModuleReference" && isValue(node.importKind)
          ? Option.some(node.moduleReference.expression.value)
          : Option.none(),
      ),
    ImportExpression: (node) => add(literalSpecifier(node.source)),
    CallExpression: (node) =>
      add(
        node.callee.type === "Identifier" && node.callee.name === "require"
          ? literalSpecifier(Array.head(node.arguments).pipe(Option.getOrUndefined))
          : Option.none(),
      ),
  }).visit(parsed.program);

  return Result.succeed(specifiers);
};
