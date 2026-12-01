import * as Array from "effect/Array";
import * as String from "effect/String";

import { definePlugin, defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

import { unwrap } from "./unwrap.ts";

type Node = ESTree.Node;

type Names = { readonly context: Set<string>; readonly layer: Set<string> };

// The local names that reach `effect/Context` and `effect/Layer`: a namespace import of the module, or the named
// `Context` or `Layer` from `effect`, which `pourover-effect-imports/namespace-imports` rejects anyway.
const importedNames = (program: ESTree.Program): Names => {
  const context = new Set<string>();
  const layer = new Set<string>();

  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") {
      continue;
    }

    const source = statement.source.value;

    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportNamespaceSpecifier" && source === "effect/Context") {
        context.add(specifier.local.name);
      }

      if (specifier.type === "ImportNamespaceSpecifier" && source === "effect/Layer") {
        layer.add(specifier.local.name);
      }

      if (specifier.type === "ImportSpecifier" && source === "effect" && specifier.imported.type === "Identifier") {
        if (specifier.imported.name === "Context") {
          context.add(specifier.local.name);
        }

        if (specifier.imported.name === "Layer") {
          layer.add(specifier.local.name);
        }
      }
    }
  }

  return { context, layer };
};

const isMember = (node: Node, namespaces: Set<string>, property?: string): boolean => {
  const target = unwrap(node);

  if (target.type !== "MemberExpression" || target.computed || target.property.type !== "Identifier") {
    return false;
  }

  const object = unwrap(target.object);

  return (
    object.type === "Identifier" &&
    namespaces.has(object.name) &&
    (property === undefined || target.property.name === property)
  );
};

// `Context.Service<Self, Service>()(key, options)`: the inner call, which carries the type arguments, or undefined.
const serviceCall = (superClass: Node | null, names: Names): ESTree.CallExpression | undefined => {
  if (superClass === null) {
    return undefined;
  }

  const outer = unwrap(superClass);

  if (outer.type !== "CallExpression") {
    return undefined;
  }

  const inner = unwrap(outer.callee);

  return inner.type === "CallExpression" && isMember(inner.callee, names.context, "Service") ? inner : undefined;
};

const serviceClasses = (program: ESTree.Program, names: Names): ReadonlyArray<ESTree.Class> => {
  const classes: globalThis.Array<ESTree.Class> = [];

  for (const statement of program.body) {
    const declaration =
      statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
        ? statement.declaration
        : statement;

    if (
      declaration !== null &&
      (declaration.type === "ClassDeclaration" || declaration.type === "ClassExpression") &&
      serviceCall(declaration.superClass, names) !== undefined
    ) {
      classes.push(declaration);
    }
  }

  return classes;
};

// What a layer expression is built over: the first argument of a `Layer.<constructor>(tag, …)` call, directly or
// curried (`Layer.succeed(tag)(value)`), or the class of a `<Class>.layer…` member, called or not, each also as the
// receiver of a `.pipe(…)` chain.
const layerTag = (node: Node, names: Names): Node | undefined => {
  const target = unwrap(node);

  if (
    target.type === "MemberExpression" &&
    !target.computed &&
    target.property.type === "Identifier" &&
    String.startsWith("layer")(target.property.name)
  ) {
    return unwrap(target.object);
  }

  if (target.type !== "CallExpression") {
    return undefined;
  }

  const callee = unwrap(target.callee);

  if (isMember(callee, names.layer)) {
    const [tag] = target.arguments;

    return tag === undefined || tag.type === "SpreadElement" ? undefined : unwrap(tag);
  }

  if (callee.type === "CallExpression") {
    return layerTag(callee, names);
  }

  if (callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier") {
    return callee.property.name === "pipe" ? layerTag(callee.object, names) : layerTag(callee, names);
  }

  return undefined;
};

const isLiveName = (name: string): boolean => name.length > 4 && String.endsWith("Live")(name);

export const liveSuffix = defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Keep the `Live` suffix off a `Context.Service` class's own layer (root AGENTS.md, \"Effect endpoint composition\"): a `const <X>Live = Layer.<constructor>(<Class>, …)`, curried or piped, or `<Class>.layer…`, called or piped, where `<Class>` is a class declared in the same file that extends `Context.Service`, and a `static <x>Live` field of such a class built the same way over `this` or the class, are refused; the class's layer is `static readonly layer = Layer.effect(this, this.make)`. A syntax check over one file: a service class imported from another file, a tag that is not a class (`Context.Reference`), a layer bound under another name and then renamed, a destructured binding, an aliased `Layer` member (`const effect = Layer.effect`), a layer built by a helper function, `Function.pipe(…, Layer.effect(<Class>))` and `Layer.provide(<Class>.layer, …)` pass. A `Live` constant over a Domain block, middleware or `HttpApi` group is the allowed case and passes.",
    },
    messages: {
      liveSuffix:
        '`{{name}}` is `{{service}}`\'s own layer, and a `Context.Service` class has no separate `Live` constant. Write it as `static readonly layer = Layer.effect(this, this.make)` on the class, or give a variant a descriptive name such as `layerAt` (root AGENTS.md, "Effect endpoint composition").',
    },
    schema: [],
  },
  create(context) {
    let names: Names = { context: new Set(), layer: new Set() };
    let services = new Set<string>();

    const serviceOf = (tag: Node | undefined, self: string | undefined): string | undefined => {
      if (tag === undefined) {
        return undefined;
      }

      if (tag.type === "ThisExpression") {
        return self;
      }

      return tag.type === "Identifier" && services.has(tag.name) ? tag.name : undefined;
    };

    return {
      Program(program) {
        names = importedNames(program);
        services = new Set(
          Array.flatMap(serviceClasses(program, names), (declaration) =>
            declaration.id === null ? [] : [declaration.id.name],
          ),
        );
      },
      VariableDeclarator(declarator) {
        if (declarator.id.type !== "Identifier" || declarator.init === null || !isLiveName(declarator.id.name)) {
          return;
        }

        const service = serviceOf(layerTag(declarator.init, names), undefined);

        if (service !== undefined) {
          context.report({ node: declarator, messageId: "liveSuffix", data: { name: declarator.id.name, service } });
        }
      },
      PropertyDefinition(field) {
        if (field.key.type !== "Identifier" || field.value === null || !isLiveName(field.key.name)) {
          return;
        }

        const owner = field.parent.parent;

        if (
          owner === null ||
          (owner.type !== "ClassDeclaration" && owner.type !== "ClassExpression") ||
          owner.id === null ||
          serviceCall(owner.superClass, names) === undefined
        ) {
          return;
        }

        const self = owner.id.name;
        const tag = layerTag(field.value, names);
        const service = tag?.type === "Identifier" && tag.name === self ? self : serviceOf(tag, self);

        if (service !== undefined) {
          context.report({ node: field, messageId: "liveSuffix", data: { name: field.key.name, service } });
        }
      },
    };
  },
});

type Member = ESTree.TSSignature;

// The positional parameters of one operation in a service's type, `this` left out, or undefined when the member is
// not an operation.
const parametersOf = (member: Member): ReadonlyArray<ESTree.ParamPattern> | undefined => {
  if (member.type === "TSMethodSignature") {
    return member.params;
  }

  if (member.type !== "TSPropertySignature" || member.typeAnnotation === null) {
    return undefined;
  }

  const annotation = member.typeAnnotation.typeAnnotation;

  return annotation.type === "TSFunctionType" ? annotation.params : undefined;
};

const isThis = (parameter: ESTree.ParamPattern): boolean =>
  parameter.type === "Identifier" && parameter.name === "this";

const memberName = (member: Member): string => {
  if (member.type !== "TSPropertySignature" && member.type !== "TSMethodSignature") {
    return "(operation)";
  }

  return member.key.type === "Identifier" ? member.key.name : "(operation)";
};

// Members of a type literal or interface declared in the same file under `name`, or nothing.
const declaredMembers = (program: ESTree.Program, name: string): ReadonlyArray<Member> => {
  for (const statement of program.body) {
    const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;

    if (
      declaration?.type === "TSTypeAliasDeclaration" &&
      declaration.id.name === name &&
      declaration.typeAnnotation.type === "TSTypeLiteral"
    ) {
      return declaration.typeAnnotation.members;
    }

    if (declaration?.type === "TSInterfaceDeclaration" && declaration.id.name === name) {
      return declaration.body.body;
    }
  }

  return [];
};

const serviceMembers = (program: ESTree.Program, call: ESTree.CallExpression): ReadonlyArray<Member> => {
  const surface = call.typeArguments?.params[1];

  if (surface === undefined) {
    return [];
  }

  if (surface.type === "TSTypeLiteral") {
    return surface.members;
  }

  return surface.type === "TSTypeReference" && surface.typeName.type === "Identifier"
    ? declaredMembers(program, surface.typeName.name)
    : [];
};

export const oneInput = defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        'Give each operation of a `Context.Service` one named input object (root AGENTS.md, "Effect endpoint composition"): an operation with two or more parameters, or a rest parameter, in the service type a `class … extends Context.Service<Self, Service>()` names is refused, when that type is a type literal written there or a type alias of a type literal or an interface declared in the same file. A `this` parameter does not count. A syntax check that counts parameters only: it cannot tell a lone domain record, which counts as the one object, from a lone primitive, id, `Request`, `Option`, `Redacted` or callback, which should become a named field, so that half stays a review rule. A service type imported from another file, built with `&`, `Pick` or another generic, a member typed through an alias of a function type, a nested object of operations, a service class bound to a `const`, a service typed only from its `make`, an operation typed as a union such as `((a, b) => …) | undefined` and a member an interface inherits pass.',
    },
    messages: {
      oneInput:
        '`{{operation}}` on `{{service}}` takes positional parameters. Take one record of named fields instead, such as `{{operation}}({ … })` (root AGENTS.md, "Effect endpoint composition").',
    },
    schema: [],
  },
  create(context) {
    return {
      Program(program) {
        const names = importedNames(program);

        for (const declaration of serviceClasses(program, names)) {
          const call = serviceCall(declaration.superClass, names);

          if (call === undefined) {
            continue;
          }

          const service = declaration.id?.name ?? "(service)";

          for (const member of serviceMembers(program, call)) {
            const parameters = Array.filter(parametersOf(member) ?? [], (parameter) => !isThis(parameter));
            const positional = parameters.length >= 2 || Array.some(parameters, (p) => p.type === "RestElement");

            if (positional) {
              context.report({
                node: member,
                messageId: "oneInput",
                data: { operation: memberName(member), service },
              });
            }
          }
        }
      },
    };
  },
});

// @public -- oxlint `jsPlugins` load this module's default export.
export default definePlugin({
  meta: { name: "pourover-effect-services" },
  rules: {
    "live-suffix": liveSuffix,
    "one-input": oneInput,
  },
});
