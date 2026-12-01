import * as Array from "effect/Array";
import * as Option from "effect/Option";

import type { Context, ESTree } from "@oxlint/plugins";

import { unwrap } from "./unwrap.ts";

const EFFECT_SOURCE = "effect/Effect";

// The local names of the file's value namespace imports of `source`, such as `Effect` or an alias `Fx` for
// `effect/Effect`.
export const namespaceImports = (program: ESTree.Program, source: string): ReadonlySet<string> => {
  const names = new Set<string>();

  for (const statement of program.body) {
    if (
      statement.type !== "ImportDeclaration" ||
      statement.importKind === "type" ||
      statement.source.value !== source
    ) {
      continue;
    }

    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportNamespaceSpecifier") {
        names.add(specifier.local.name);
      }
    }
  }

  return names;
};

export const effectNamespaces = (program: ESTree.Program): ReadonlySet<string> =>
  namespaceImports(program, EFFECT_SOURCE);

// The member name of `<Effect>.<member>`, `<Effect>` being one of `names`, or undefined for any other expression.
export const effectMember = (names: ReadonlySet<string>, node: ESTree.Node): string | undefined => {
  const target = unwrap(node);

  if (
    target.type !== "MemberExpression" ||
    target.computed ||
    target.property.type !== "Identifier" ||
    target.object.type !== "Identifier" ||
    !names.has(target.object.name)
  ) {
    return undefined;
  }

  return target.property.name;
};

// Whether an identifier, in an expression or a type, resolves to an import binding rather than to a parameter, local,
// type parameter, type alias or interface of the same name in scope. One the scope manager does not list counts as the
// import, so a rule that asks fails closed.
export const resolvesToImport = (context: Context, node: ESTree.Node): boolean =>
  Option.match(
    Array.findFirst(context.sourceCode.getScope(node).references, (reference) => reference.identifier === node),
    {
      onNone: () => true,
      onSome: ({ resolved }) =>
        resolved === null || Array.some(resolved.defs, (definition) => definition.type === "ImportBinding"),
    },
  );
