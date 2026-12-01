// Ported from rat-stack (https://github.com/joelhooks/rat-stack, scripts/oxlint-plugin-patterns.ts at
// 8f05acbf785f3f6e0a8cd1d06797db8c7a5785fd: `no-module-level-mutable-state`, `shared-waiters` and their helpers),
// with the `declare` skip from executor (https://github.com/UsefulSoftwareCo/executor, scripts/oxlint-plugin.ts).
// Pourover's own additions, not from either: the container check, the constructors after `TxSemaphore`, the
// module-level fiber check and the deferring Layer forms.
// MIT License. Copyright (c) 2026 Joel Hooks. Copyright (c) 2026 Rhys Sullivan.
//
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
// documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
// rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
// permit persons to whom the Software is furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
// Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
// WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
// COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as String from "effect/String";

import { definePlugin, defineRule } from "@oxlint/plugins";
import type { Context, ESTree, Scope, Variable } from "@oxlint/plugins";

import { unwrap } from "./unwrap.ts";

type Node = ESTree.Node;

const FUNCTION_TYPES = new Set<Node["type"]>(["ArrowFunctionExpression", "FunctionDeclaration", "FunctionExpression"]);

const HOISTING_BOUNDARIES = new Set<Node["type"]>([
  ...FUNCTION_TYPES,
  "StaticBlock",
  "TSDeclareFunction",
  "TSModuleBlock",
]);

// True when `var` hoists the binding to the module, rather than into a function, a static block or a namespace.
const isModuleScoped = (node: Node): boolean => {
  let current: Node | null = node.parent;

  while (current !== null && current.type !== "Program") {
    if (HOISTING_BOUNDARIES.has(current.type)) {
      return false;
    }

    current = current.parent;
  }

  return current !== null;
};

const isModuleScope = (scope: Scope): boolean => scope.type === "module" || scope.type === "global";

const staticName = (node: Node): string | undefined => {
  if (node.type === "Identifier") {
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

const variableOf = (name: string, scope: Scope | null): Variable | undefined => {
  let current = scope;

  while (current !== null) {
    const found = current.set.get(name);

    if (found !== undefined) {
      return found;
    }

    current = current.upper;
  }

  return undefined;
};

const isStable = (variable: Variable): boolean =>
  Array.every(variable.references, (reference) => !reference.isWrite() || reference.init);

// What an expression names: a module and, unless it is the module's namespace, one of its exports.
type Identity = { readonly module: string; readonly name: string | undefined };

const importedName = (specifier: ESTree.ImportSpecifier): string => staticName(specifier.imported) ?? "";

const loadedModule = (node: Node): Option.Option<Identity> => {
  const target = unwrap(node);

  if (target.type === "AwaitExpression") {
    return loadedModule(target.argument);
  }

  if (target.type === "ImportExpression") {
    return Option.map(Option.fromNullishOr(staticName(unwrap(target.source))), (module) => ({
      module,
      name: undefined,
    }));
  }

  if (target.type === "CallExpression") {
    const callee = unwrap(target.callee);
    const [argument] = target.arguments;

    if (callee.type === "Identifier" && callee.name === "require" && argument !== undefined) {
      return Option.map(Option.fromNullishOr(staticName(unwrap(argument))), (module) => ({ module, name: undefined }));
    }
  }

  return Option.none();
};

const identityOf = (context: Context, node: Node, seen: Set<Node> = new Set()): Option.Option<Identity> => {
  const target = unwrap(node);

  if (target.type === "MemberExpression") {
    return Option.flatMap(identityOf(context, target.object, seen), (owner) =>
      owner.name === undefined || owner.name === "Effect"
        ? Option.map(Option.fromNullishOr(memberName(target)), (name) => ({ module: owner.module, name }))
        : Option.none(),
    );
  }

  if (target.type !== "Identifier") {
    return loadedModule(target);
  }

  const variable = variableOf(target.name, context.sourceCode.getScope(target));
  const definition = Option.flatMap(Option.fromNullishOr(variable), (found) => Array.head(found.defs));

  return Option.flatMap(definition, ({ type, node: declared, parent }) => {
    if (seen.has(declared)) {
      return Option.none();
    }

    seen.add(declared);

    if (type === "ImportBinding" && parent?.type === "ImportDeclaration") {
      return Option.some({
        module: parent.source.value,
        name: declared.type === "ImportSpecifier" ? importedName(declared) : undefined,
      });
    }

    if (
      type !== "Variable" ||
      declared.type !== "VariableDeclarator" ||
      variable === undefined ||
      !isStable(variable)
    ) {
      return Option.none();
    }

    const { id, init } = declared;

    if (init === null) {
      return Option.none();
    }

    if (id.type !== "ObjectPattern") {
      return identityOf(context, init, seen);
    }

    const property = Array.findFirst(
      id.properties,
      (candidate): candidate is ESTree.BindingProperty =>
        candidate.type === "Property" && candidate.value.type === "Identifier" && candidate.value.name === target.name,
    );

    return Option.flatMap(property, (found) =>
      Option.flatMap(identityOf(context, init, seen), (owner) => {
        const key = found.computed ? staticName(unwrap(found.key)) : staticName(found.key);

        if ((owner.name !== undefined && owner.name !== "Effect") || key === undefined) {
          return Option.none();
        }

        return Option.some({
          module: owner.name === undefined ? owner.module : `${owner.module}/${owner.name}`,
          name: key,
        });
      }),
    );
  });
};

// The Effect constructors that build state a module binding would share, by the `effect/<Name>` module that exports
// them. Read from the pinned Effect, repos/effect/packages/effect/src.
const WAITING_CONSTRUCTORS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["Deferred", new Set(["make", "makeUnsafe"])],
  ["Cache", new Set(["make", "makeWith"])],
  ["Ref", new Set(["make", "makeUnsafe"])],
  ["Semaphore", new Set(["make", "makeUnsafe"])],
  ["Queue", new Set(["make", "bounded", "unbounded", "dropping", "sliding"])],
  ["Latch", new Set(["make", "makeUnsafe"])],
  ["PubSub", new Set(["make", "bounded", "unbounded", "dropping", "sliding"])],
  ["PartitionedSemaphore", new Set(["make", "makeUnsafe"])],
  ["TxSemaphore", new Set(["make"])],
  ["Scope", new Set(["make", "makeUnsafe"])],
  ["FiberSet", new Set(["make", "makeRuntime", "makeRuntimePromise"])],
  ["FiberMap", new Set(["make", "makeRuntime", "makeRuntimePromise"])],
  ["FiberHandle", new Set(["make", "makeRuntime", "makeRuntimePromise"])],
  ["SynchronizedRef", new Set(["make", "makeUnsafe"])],
  ["SubscriptionRef", new Set(["make"])],
  ["MutableRef", new Set(["make"])],
  ["MutableHashMap", new Set(["empty", "make", "fromIterable"])],
  ["MutableHashSet", new Set(["empty", "make", "fromIterable"])],
  ["MutableList", new Set(["make"])],
]);

// These build their value when called, not when an Effect runs, so no Layer defers them.
const EAGER_PRIMITIVES = new Set(["MutableRef", "MutableHashMap", "MutableHashSet", "MutableList"]);

type Construction = { readonly primitive: string; readonly name: string };

const constructs = (primitive: string | undefined, name: string | undefined): Option.Option<Construction> =>
  primitive !== undefined && name !== undefined && WAITING_CONSTRUCTORS.get(primitive)?.has(name) === true
    ? Option.some({ primitive, name })
    : Option.none();

const isEager = ({ primitive, name }: Construction): boolean =>
  name === "makeUnsafe" || EAGER_PRIMITIVES.has(primitive);

// The submodule an `effect/<Name>` import names, such as `Ref` for `effect/Ref`.
const effectSubmodule = (module: string): string | undefined =>
  String.startsWith("effect/")(module) ? String.slice("effect/".length)(module) : undefined;

// The construction a call makes, when it is `make` through `effect/Ref` or `Ref.make` through `effect`, under any alias.
const waitingConstructor = (context: Context, call: ESTree.CallExpression): Option.Option<Construction> => {
  const callee = unwrap(call.callee);

  const direct = Option.flatMap(identityOf(context, callee), ({ module, name }) =>
    constructs(effectSubmodule(module), name),
  );

  if (Option.isSome(direct) || callee.type !== "MemberExpression") {
    return direct;
  }

  return Option.flatMap(identityOf(context, callee.object), (owner) =>
    owner.module === "effect" ? constructs(owner.name, memberName(callee)) : Option.none(),
  );
};

// True when `node` names one of `names` exported by `module`, through `module` itself or through `effect`'s namespace
// of the same name, such as `Layer.effect` through `effect/Layer` or `effect`'s `Layer`.
const namesExport = (context: Context, node: Node, module: string, names: ReadonlySet<string>): boolean => {
  const target = unwrap(node);

  if (Option.exists(identityOf(context, target), (found) => found.module === module && names.has(found.name ?? ""))) {
    return true;
  }

  return (
    target.type === "MemberExpression" &&
    names.has(memberName(target) ?? "") &&
    Option.exists(
      identityOf(context, target.object),
      (owner) => owner.module === "effect" && owner.name === effectSubmodule(module),
    )
  );
};

// The Layer constructors whose Effect argument runs once per layer build, not at module load
// (repos/effect/packages/effect/src/Layer.ts: `effect`, `effectContext`, `effectDiscard`, `unwrap`).
const LAYER_OWNERS = new Set(["effect", "effectContext", "effectDiscard", "unwrap"]);

const isLayerConstructor = (context: Context, node: Node): boolean =>
  namesExport(context, node, "effect/Layer", LAYER_OWNERS);

const RUNS = new Set(["runSync", "runSyncExit", "runPromise", "runPromiseExit", "runFork", "runCallback"]);

const RUNS_WITH = new Set([
  "runSyncWith",
  "runSyncExitWith",
  "runPromiseWith",
  "runPromiseExitWith",
  "runForkWith",
  "runCallbackWith",
]);

// `Effect.runFork(…)`, or the curried `Effect.runForkWith(services)(…)`, for the names given.
const isRunOf = (
  context: Context,
  call: ESTree.CallExpression,
  runs: ReadonlySet<string>,
  withs: ReadonlySet<string>,
) => {
  const callee = unwrap(call.callee);

  return (
    namesExport(context, callee, "effect/Effect", runs) ||
    (callee.type === "CallExpression" && namesExport(context, callee.callee, "effect/Effect", withs))
  );
};

const isRun = (context: Context, call: ESTree.CallExpression): boolean => isRunOf(context, call, RUNS, RUNS_WITH);

const FORKS = new Set(["runFork", "runCallback"]);

const FORKS_WITH = new Set(["runForkWith", "runCallbackWith"]);

// True when the call runs as the module loads: in a top-level statement, a module-level initializer, a static field or
// a static block, not inside a function or an instance field.
const runsAtModuleLoad = (node: Node): boolean => {
  let current: Node | null = node.parent;

  while (current !== null && current.type !== "Program") {
    if (FUNCTION_TYPES.has(current.type) || (current.type === "PropertyDefinition" && !current.static)) {
      return false;
    }

    current = current.parent;
  }

  return current !== null;
};

const PIPES = new Set(["pipe"]);

// `x.pipe(…)`, or `pipe(…)` from `effect/Function`.
const isPipe = (context: Context, call: ESTree.CallExpression): boolean => {
  const callee = unwrap(call.callee);

  return (
    (callee.type === "MemberExpression" && memberName(callee) === "pipe") ||
    namesExport(context, callee, "effect/Function", PIPES)
  );
};

// A pipe stage that turns an Effect into a Layer: `Layer.effect(Tag)` or `Layer.unwrap`.
const isLayerStage = (context: Context, node: Node): boolean => {
  const target = unwrap(node);

  return (
    isLayerConstructor(context, target) ||
    (target.type === "CallExpression" && isLayerConstructor(context, target.callee))
  );
};

// True when a Layer runs the construction once per build rather than the module running it at load: it sits in the
// Effect argument of `Layer.effect(Tag, …)` or `Layer.effect(Tag)(…)`, or before a Layer stage of a pipe, with no
// `Effect.run*` call between. A construction that builds when called never counts as owned.
const isLayerOwned = (context: Context, call: ESTree.CallExpression, construction: Construction): boolean => {
  if (isEager(construction)) {
    return false;
  }

  let child: Node = call;
  let current: Node | null = call.parent;

  while (current !== null && current.type !== "Program") {
    if (current.type === "CallExpression") {
      const callee = unwrap(current.callee);
      const isArgument = Array.some(current.arguments, (argument) => argument === child);

      if (isArgument && isRun(context, current)) {
        return false;
      }

      if (
        isArgument &&
        (isLayerConstructor(context, callee) ||
          (callee.type === "CallExpression" && isLayerConstructor(context, callee.callee)))
      ) {
        return true;
      }

      if (isPipe(context, current)) {
        const stage = Array.findFirstIndex(current.arguments, (argument) => isLayerStage(context, argument));
        const position = Array.findFirstIndex(current.arguments, (argument) => argument === child);

        const before =
          child === current.callee ||
          Option.exists(
            Option.zipWith(position, stage, (at, layer) => at < layer),
            Boolean,
          );

        if (Option.isSome(stage) && before) {
          return true;
        }
      }
    }

    child = current;
    current = current.parent;
  }

  return false;
};

const isDurableObjectInstanceField = (context: Context, field: ESTree.PropertyDefinition): boolean => {
  const owner = field.parent.parent;

  if (field.static || (owner?.type !== "ClassDeclaration" && owner?.type !== "ClassExpression")) {
    return false;
  }

  const { superClass } = owner;

  return (
    superClass !== null &&
    Option.exists(
      identityOf(context, superClass),
      ({ module, name }) => module === "cloudflare:workers" && name === "DurableObject",
    )
  );
};

// The module `const` or class field that keeps a construction alive past one call, if any.
const sharedOwner = (context: Context, node: Node): Option.Option<Node> => {
  let current: Node | null = node.parent;

  while (current !== null) {
    if (FUNCTION_TYPES.has(current.type)) {
      return Option.none();
    }

    if (current.type === "PropertyDefinition") {
      return isDurableObjectInstanceField(context, current) ? Option.none() : Option.some(current);
    }

    if (
      current.type === "VariableDeclarator" &&
      current.parent.type === "VariableDeclaration" &&
      current.parent.kind === "const" &&
      isModuleScoped(current)
    ) {
      return Option.some(current);
    }

    current = current.parent;
  }

  return Option.none();
};

const CONTAINER_CONSTRUCTORS = new Set(["Map", "Set", "WeakMap", "WeakSet", "Array"]);

const MUTATING_METHODS = new Set([
  "add",
  "clear",
  "copyWithin",
  "delete",
  "fill",
  "pop",
  "push",
  "reverse",
  "set",
  "shift",
  "sort",
  "splice",
  "unshift",
]);

const isContainer = (node: Node): boolean => {
  const target = unwrap(node);

  if (target.type === "ArrayExpression" || target.type === "ObjectExpression") {
    return true;
  }

  if (target.type !== "NewExpression") {
    return false;
  }

  const callee = unwrap(target.callee);

  return callee.type === "Identifier" && CONTAINER_CONSTRUCTORS.has(callee.name);
};

const TRANSPARENT = new Set<Node["type"]>([
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
]);

// True when the reference writes into the container through a member chain rooted at it: `cache.set(…)`,
// `state.count = 1`, `state.items.push(…)`, `delete table[key]`, `counts[key]++`.
const writesThrough = (identifier: Node): boolean => {
  let member: Node = identifier;
  let parent: Node | null = identifier.parent;

  while (
    parent !== null &&
    (TRANSPARENT.has(parent.type) || (parent.type === "MemberExpression" && parent.object === member))
  ) {
    member = parent;
    parent = parent.parent;
  }

  if (member.type !== "MemberExpression") {
    return false;
  }

  switch (parent?.type) {
    case "CallExpression":
      return parent.callee === member && MUTATING_METHODS.has(memberName(member) ?? "");
    case "AssignmentExpression":
      return parent.left === member;
    case "UpdateExpression":
      return true;
    case "UnaryExpression":
      return parent.operator === "delete";
    default:
      return false;
  }
};

const insideFunction = (scope: Scope): boolean => !isModuleScope(scope.variableScope);

export const noModuleLevelMutableState = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep state out of module-level `let` and `var` bindings, and out of a module-level array, object, `Map`, `Set`, `WeakMap` or `WeakSet` that a function in the same file writes through a member chain rooted at its own name. A syntax check: a write through an alias, a destructured member, `Object.assign`, `Reflect.set` or another module passes, and so does a class `static` field or an instance of a class.",
    },
    messages: {
      moduleState:
        "Module-level let and var hold state that outlives one request. Every request a Worker isolate or a browser tab handles shares it, so one request's state leaks into the next. Fix: keep the state in a `Ref` inside a Layer, a Durable Object, or the function that owns it.",
      moduleContainer:
        "`{{name}}` is a module-level container that a function writes, so every request a Worker isolate or a browser tab handles shares what it holds. Fix: build the container inside the function or service that owns it, or keep the state in a `Ref` inside a Layer or a Durable Object.",
    },
    schema: [],
  },
  create(context) {
    return {
      VariableDeclaration(node) {
        if (node.declare === true) {
          return;
        }

        if (node.kind === "let" || node.kind === "var") {
          const moduleScoped =
            node.kind === "let" ? isModuleScope(context.sourceCode.getScope(node)) : isModuleScoped(node);

          if (moduleScoped) {
            context.report({ node, messageId: "moduleState" });
          }

          return;
        }

        if (node.kind !== "const" || !isModuleScope(context.sourceCode.getScope(node))) {
          return;
        }

        for (const declarator of node.declarations) {
          if (declarator.id.type !== "Identifier" || declarator.init === null || !isContainer(declarator.init)) {
            continue;
          }

          const [variable] = context.sourceCode.getDeclaredVariables(declarator);

          const written =
            variable !== undefined &&
            Array.some(
              variable.references,
              (reference) => insideFunction(reference.from) && writesThrough(reference.identifier),
            );

          if (written) {
            context.report({ node: declarator, messageId: "moduleContainer", data: { name: declarator.id.name } });
          }
        }
      },
    };
  },
});

export const sharedWaiters = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep the construction of Effect's Deferred, Cache, Ref, Semaphore, Queue, Latch, PubSub, PartitionedSemaphore, TxSemaphore, Scope, FiberSet, FiberMap, FiberHandle, SynchronizedRef, SubscriptionRef, MutableRef, MutableHashMap, MutableHashSet and MutableList out of module `const` bindings and out of class fields outside Durable Object instances, unless a Layer defers it; and start no fiber (`Effect.runFork`, `runCallback` and their `With` forms) as the module loads. A syntax check: a constructor reached through a re-export or a local wrapper, and an RPC client or server kept in a module const, pass.",
    },
    messages: {
      moduleFiber:
        "This starts a fiber as the module loads. Workers tie a fiber to the request that created it, so the next request cannot resume or drive it, and a browser tab keeps it for its whole life. Fix: fork it inside the request's Effect, or in a Layer with `Layer.effectDiscard(Effect.forkScoped(...))`.",
      sharedWaiter:
        "This Effect primitive lives at module level or outside a Durable Object instance. Worker request contexts then share its state or pending work, so another caller sees it, hangs or gets a 503. Fix: construct it inside a request-owned Effect or a Durable Object instance; for Layers use `Layer.effect(Tag, Ref.make(...))`, not `Layer.succeed(Tag, Ref.makeUnsafe(...))`, and never store it or its run result in a module const.",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        if (isRunOf(context, node, FORKS, FORKS_WITH) && runsAtModuleLoad(node)) {
          context.report({ node, messageId: "moduleFiber" });

          return;
        }

        if (Option.isNone(sharedOwner(context, node))) {
          return;
        }

        const construction = waitingConstructor(context, node);

        if (Option.exists(construction, (found) => !isLayerOwned(context, node, found))) {
          context.report({ node, messageId: "sharedWaiter" });
        }
      },
    };
  },
});

// @public -- oxlint `jsPlugins` load this module's default export.
export default definePlugin({
  meta: { name: "pourover-module-state" },
  rules: {
    "no-module-level-mutable-state": noModuleLevelMutableState,
    "shared-waiters": sharedWaiters,
  },
});
