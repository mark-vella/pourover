import { definePlugin, defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

import { effectMember, effectNamespaces } from "./effect-namespace.ts";
import { unwrap } from "./unwrap.ts";

type Node = ESTree.Node;

type FunctionNode = ESTree.ArrowFunctionExpression | ESTree.Function;

const loneExpression = (fn: FunctionNode): Node | undefined => {
  const { body } = fn;

  if (body === null || body === undefined) {
    return undefined;
  }

  if (body.type !== "BlockStatement") {
    return body;
  }

  const [statement, ...rest] = body.body;

  if (statement?.type !== "ReturnStatement" || rest.length > 0 || statement.argument === null) {
    return undefined;
  }

  return statement.argument;
};

const bindingName = (fn: FunctionNode): string | undefined => {
  if (fn.type === "FunctionDeclaration") {
    return fn.id?.name;
  }

  const { parent } = fn;

  if (parent.type === "VariableDeclarator" && parent.init === fn && parent.id.type === "Identifier") {
    return parent.id.name;
  }

  // A class field, an object member, or a class method (a getter, a setter and a constructor are not).
  const isMember =
    parent.type === "PropertyDefinition" ||
    (parent.type === "Property" && parent.kind === "init") ||
    (parent.type === "MethodDefinition" && parent.kind === "method");

  if (isMember && parent.value === fn && !parent.computed) {
    return parent.key.type === "Identifier" ? parent.key.name : undefined;
  }

  return undefined;
};

// `<Effect>.<member>(…)` with exactly `arity` arguments.
const isEffectCall = (effectNames: ReadonlySet<string>, node: Node, member: string, arity: number): boolean =>
  node.type === "CallExpression" &&
  node.arguments.length === arity &&
  effectMember(effectNames, node.callee) === member;

// `<Effect>.gen(function* () { … })`, the one-argument form.
const isEffectGen = (effectNames: ReadonlySet<string>, node: Node): boolean => {
  if (!isEffectCall(effectNames, node, "gen", 1) || node.type !== "CallExpression") {
    return false;
  }

  const [body] = node.arguments;

  return body?.type === "FunctionExpression" && body.generator;
};

// `effecttsgo/effect-fn-opportunity` skips any function with a return type annotation
// (`isEffectFnOpportunityCandidate` in Effect-TS/tsgo 0.64.1, internal/typeparser/effect_fn_opportunity.go:92-108,
// and `is_effect_fn_opportunity_candidate` in crates/ets_typeparser/src/effect_fn_opportunity.rs:138-155).
// This rule reports that shape only, so the two never report the same function.
export const noAnnotatedGenWrapper = defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Disallow a function with a return type whose whole body is `Effect.gen(function* () { … })`; use `Effect.fnUntraced`.",
    },
    messages: {
      wrapper:
        "`{{name}}` only wraps Effect.gen. Write it as `Effect.fnUntraced(function* (…): Effect.gen.Return<A, E, R> { … })` with the same parameters.",
    },
    schema: [],
  },
  create(context) {
    let effectNames: ReadonlySet<string> = new Set();

    const check = (fn: FunctionNode): void => {
      if (fn.async || fn.generator || fn.returnType === null || fn.returnType === undefined) {
        return;
      }

      const name = bindingName(fn);
      const expression = loneExpression(fn);

      if (name !== undefined && expression !== undefined && isEffectGen(effectNames, unwrap(expression))) {
        context.report({ node: fn, messageId: "wrapper", data: { name } });
      }
    };

    return {
      Program(program) {
        effectNames = effectNamespaces(program);
      },
      ArrowFunctionExpression: check,
      FunctionExpression: check,
      FunctionDeclaration: check,
    };
  },
});

// `effecttsgo/effect-fn-opportunity` does not see through the `Effect.scoped` wrapper (reviews of P3 measured it), and
// `no-annotated-gen-wrapper` reads a bare gen only, so this rule reports the scoped shape with or without a return type.
export const noScopedGenWrapper = defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Disallow a named function whose whole body is `Effect.scoped(Effect.gen(function* () { … }))`, with or without a return type; use `Effect.fnUntraced(function* (…) { … }, Effect.scoped)`. A named function is a function declaration, a function bound to a `const` or `let`, an object member, a class field or a class method, each with a static name. A syntax check: it reads the function's lone expression only, so an `Effect.gen(…).pipe(Effect.scoped)` body, a body that pipes the scoped gen, an anonymous callback such as a test body, a getter, a setter, a computed or string-keyed member, a function under `as` or assigned after its declaration, an async or generator function, a gen with a `self` option, and an `Effect` that is not a namespace import of `effect/Effect` (a named import, a re-export or a local alias) pass.",
    },
    messages: {
      wrapper:
        "`{{name}}` only wraps Effect.gen in Effect.scoped. Write it as `Effect.fnUntraced(function* (…) { … }, Effect.scoped)` with the same parameters.",
    },
    schema: [],
  },
  create(context) {
    let effectNames: ReadonlySet<string> = new Set();

    const check = (fn: FunctionNode): void => {
      if (fn.async || fn.generator) {
        return;
      }

      const name = bindingName(fn);
      const expression = loneExpression(fn);

      if (name === undefined || expression === undefined) {
        return;
      }

      const scoped = unwrap(expression);

      if (scoped.type !== "CallExpression" || !isEffectCall(effectNames, scoped, "scoped", 1)) {
        return;
      }

      const [inner] = scoped.arguments;

      if (inner !== undefined && isEffectGen(effectNames, unwrap(inner))) {
        context.report({ node: fn, messageId: "wrapper", data: { name } });
      }
    };

    return {
      Program(program) {
        effectNames = effectNamespaces(program);
      },
      ArrowFunctionExpression: check,
      FunctionExpression: check,
      FunctionDeclaration: check,
    };
  },
});

const TRANSPARENT = new Set<Node["type"]>([
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
]);

type Enclosing = {
  readonly child: Node;
  readonly parent: Node | null;
};

const outside = (node: Node): Enclosing => {
  let child: Node = node;
  let parent: Node | null = node.parent;

  while (parent !== null && TRANSPARENT.has(parent.type)) {
    child = parent;
    parent = child.parent;
  }

  return { child, parent };
};

const standsAlone = (assignment: Node): boolean => {
  const { child, parent } = outside(assignment);

  return (
    parent?.type === "ExpressionStatement" ||
    (parent?.type === "ForStatement" && (parent.init === child || parent.update === child))
  );
};

const isBinding = (node: Node, parent: Node): boolean => {
  switch (parent.type) {
    case "ExpressionStatement":
    case "ReturnStatement":
    case "VariableDeclarator":
      return true;
    case "AssignmentExpression":
      return parent.operator === "=" && parent.right === node && standsAlone(parent);
    default:
      return false;
  }
};

export const noNestedYield = defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Disallow `yield*` anywhere but a whole statement, a `return`, a variable initializer or the right of `=`; bind the yielded value to a named constant first.",
    },
    messages: {
      nested: "Bind this `yield*` to a named constant on its own line, then use the constant.",
    },
    schema: [],
  },
  create(context) {
    return {
      YieldExpression(node) {
        if (!node.delegate) {
          return;
        }

        const { child, parent } = outside(node);

        if (parent === null || !isBinding(child, parent)) {
          context.report({ node, messageId: "nested" });
        }
      },
    };
  },
});

// @public -- oxlint `jsPlugins` load this module's default export.
export default definePlugin({
  meta: { name: "pourover-effect-fn" },
  rules: {
    "no-annotated-gen-wrapper": noAnnotatedGenWrapper,
    "no-scoped-gen-wrapper": noScopedGenWrapper,
    "no-nested-yield": noNestedYield,
  },
});
