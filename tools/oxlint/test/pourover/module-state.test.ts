import * as Array from "effect/Array";

import { noModuleLevelMutableState, sharedWaiters } from "../../pourover/module-state.ts";
import { ruleTester } from "../support/rule-tester.ts";

const FILE = "apps/backend/src/fixture.ts";

// Every constructor the rule names, as the pinned Effect exports them (repos/effect/packages/effect/src).
const CONSTRUCTORS: ReadonlyArray<readonly [primitive: string, constructor: string]> = [
  ["Deferred", "make"],
  ["Deferred", "makeUnsafe"],
  ["Cache", "make"],
  ["Cache", "makeWith"],
  ["Ref", "make"],
  ["Ref", "makeUnsafe"],
  ["Semaphore", "make"],
  ["Semaphore", "makeUnsafe"],
  ["Queue", "make"],
  ["Queue", "bounded"],
  ["Queue", "unbounded"],
  ["Queue", "dropping"],
  ["Queue", "sliding"],
  ["Latch", "make"],
  ["Latch", "makeUnsafe"],
  ["PubSub", "make"],
  ["PubSub", "bounded"],
  ["PubSub", "unbounded"],
  ["PubSub", "dropping"],
  ["PubSub", "sliding"],
  ["PartitionedSemaphore", "make"],
  ["PartitionedSemaphore", "makeUnsafe"],
  ["TxSemaphore", "make"],
  ["Scope", "make"],
  ["Scope", "makeUnsafe"],
  ["FiberSet", "make"],
  ["FiberSet", "makeRuntime"],
  ["FiberSet", "makeRuntimePromise"],
  ["FiberMap", "make"],
  ["FiberMap", "makeRuntime"],
  ["FiberMap", "makeRuntimePromise"],
  ["FiberHandle", "make"],
  ["FiberHandle", "makeRuntime"],
  ["FiberHandle", "makeRuntimePromise"],
  ["SynchronizedRef", "make"],
  ["SynchronizedRef", "makeUnsafe"],
  ["SubscriptionRef", "make"],
  ["MutableRef", "make"],
  ["MutableHashMap", "empty"],
  ["MutableHashMap", "make"],
  ["MutableHashMap", "fromIterable"],
  ["MutableHashSet", "empty"],
  ["MutableHashSet", "make"],
  ["MutableHashSet", "fromIterable"],
  ["MutableList", "make"],
];

// Built when called, so no Layer defers them.
const EAGER = new Set(["MutableRef", "MutableHashMap", "MutableHashSet", "MutableList"]);

const isEager = (primitive: string, constructor: string) => constructor === "makeUnsafe" || EAGER.has(primitive);

// Four ways to reach each constructor at module level, as rat-stack's own test reaches them.
const sharedForms = (primitive: string, constructor: string) => [
  `import { ${primitive} as P } from "effect";\nexport const shared = P.${constructor}(1);\n`,
  `import * as P from "effect/${primitive}";\nexport const shared = P["${constructor}"](1);\n`,
  `import { ${constructor} as construct } from "effect/${primitive}";\nexport const shared = construct(1);\n`,
  `import { ${primitive}, Effect } from "effect";\nexport const shared = await Effect.runPromise(${primitive}.${constructor}(1));\n`,
];

const ownedForms = (primitive: string, constructor: string) => [
  `import { ${primitive} as P, Effect, Layer } from "effect";\nexport const layer = Layer.effect(Tag, Effect.gen(function* () {\n  const local = yield* P.${constructor}(1);\n  return local;\n}));\n`,
  `import { ${primitive} as P } from "effect";\nexport const fetch = () => {\n  const local = P.${constructor}(1);\n  return local;\n};\n`,
  `import { ${primitive} as P } from "effect";\nimport { DurableObject } from "cloudflare:workers";\nexport class Owner extends DurableObject {\n  pending = P.${constructor}(1);\n}\n`,
  `const ${primitive} = { ${constructor}: () => 1 };\nexport const ordinary = ${primitive}.${constructor}(1);\n`,
  `import { ${primitive} as P } from "other-library";\nexport const ordinary = P.${constructor}(1);\n`,
];

// The deferring Layer forms (repos/effect/packages/effect/src/Layer.ts: `effect` and its dual, `effectContext`,
// `effectDiscard`, `unwrap`), direct, curried, piped and wrapped.
const layerForms = (primitive: string, constructor: string) => [
  `import { ${primitive} as P, Layer } from "effect";\nexport const layer = Layer.effect(Tag, P.${constructor}(1));\n`,
  `import { ${primitive} as P, Layer } from "effect";\nexport const layer = Layer.effect(Tag)(P.${constructor}(1));\n`,
  `import { ${primitive} as P, Effect, Layer } from "effect";\nexport const layer = Layer.effect(Tag, P.${constructor}(1).pipe(Effect.tap(() => Effect.void)));\n`,
  `import { ${primitive} as P, Effect, Layer } from "effect";\nexport const layer = Layer.effect(Tag, Effect.map(P.${constructor}(1), (value) => value));\n`,
  `import { ${primitive} as P, Layer } from "effect";\nexport const layer = P.${constructor}(1).pipe(Layer.effect(Tag));\n`,
  `import { ${primitive} as P, Layer } from "effect";\nimport { pipe } from "effect/Function";\nexport const layer = pipe(P.${constructor}(1), Layer.effect(Tag));\n`,
  `import * as Layer from "effect/Layer";\nimport * as P from "effect/${primitive}";\nexport const layer = Layer.effectDiscard(P.${constructor}(1));\n`,
  `import * as Layer from "effect/Layer";\nimport * as P from "effect/${primitive}";\nexport const layer = Layer.effectContext(P.${constructor}(1));\n`,
  `import { ${primitive} as P, Effect, Layer } from "effect";\nexport const layer = Layer.unwrap(Effect.map(P.${constructor}(1), () => Layer.empty));\n`,
];

const named = (forms: ReadonlyArray<string>, label: string, primitive: string, constructor: string) =>
  Array.map(forms, (code, index) => ({
    name: `${label} ${primitive}.${constructor} (${index + 1})`,
    filename: FILE,
    code,
  }));

const rejected = (tests: ReadonlyArray<{ readonly name: string; readonly filename: string; readonly code: string }>) =>
  Array.map(tests, (test) => ({ ...test, errors: [{ messageId: "sharedWaiter" }] }));

const deferred = Array.filter(CONSTRUCTORS, ([primitive, constructor]) => !isEager(primitive, constructor));

const eager = Array.filter(CONSTRUCTORS, ([primitive, constructor]) => isEager(primitive, constructor));

const ownedCases = Array.flatMap(CONSTRUCTORS, ([primitive, constructor]) =>
  named(ownedForms(primitive, constructor), "keeps", primitive, constructor),
);

const deferredCases = Array.flatMap(deferred, ([primitive, constructor]) =>
  named(layerForms(primitive, constructor), "a Layer defers", primitive, constructor),
);

const sharedCases = Array.flatMap(CONSTRUCTORS, ([primitive, constructor]) =>
  rejected(named(sharedForms(primitive, constructor), "shares", primitive, constructor)),
);

const eagerCases = Array.flatMap(eager, ([primitive, constructor]) =>
  rejected(named(layerForms(primitive, constructor), "a Layer cannot defer", primitive, constructor)),
);

ruleTester.run("no-module-level-mutable-state", noModuleLevelMutableState, {
  valid: [
    { name: "a module const", filename: FILE, code: "export const limit = 10;\n" },
    {
      name: "a let inside a function",
      filename: FILE,
      code: "export const sum = (values) => {\n  let total = 0;\n  for (const value of values) {\n    total += value;\n  }\n  return total;\n};\n",
    },
    {
      name: "a var inside a function",
      filename: FILE,
      code: "export function f() {\n  var local = 1;\n  return local;\n}\n",
    },
    { name: "a var inside a static block", filename: FILE, code: "class A {\n  static {\n    var x = 1;\n  }\n}\n" },
    { name: "a for-of const at module level", filename: FILE, code: "for (const value of [1]) {\n  void value;\n}\n" },
    { name: "a using binding", filename: FILE, code: "using resource = { [Symbol.dispose]() {} };\nvoid resource;\n" },
    {
      name: "an ambient declaration",
      filename: "apps/backend/src/fixture.d.ts",
      code: "declare let ambient: number;\n",
    },
    {
      name: "a module container that only module code fills",
      filename: FILE,
      code: 'const table = new Map();\ntable.set("a", 1);\nexport const read = (key) => table.get(key);\n',
    },
    {
      name: "a module container read by a function",
      filename: FILE,
      code: "const seen = new Set([1]);\nexport const has = (value) => seen.has(value);\n",
    },
    {
      name: "a module object a function passes along without writing",
      filename: FILE,
      code: "const options = { retries: 1 };\nexport const call = (run) => run(options.retries, options);\n",
    },
    {
      name: "a function's own container",
      filename: FILE,
      code: "export const collect = () => {\n  const out = [];\n  out.push(1);\n  return out;\n};\n",
    },
    {
      name: "a module array a function copies",
      filename: FILE,
      code: "const base = [1, 2];\nexport const extended = () => [...base, 3];\n",
    },
  ],
  invalid: [
    {
      name: "a module let a function increments",
      filename: FILE,
      code: "let count = 0;\nexport const next = () => ++count;\n",
      errors: [{ messageId: "moduleState" }],
    },
    {
      name: "an exported var",
      filename: FILE,
      code: "export var cache = new Map();\n",
      errors: [{ messageId: "moduleState" }],
    },
    {
      name: "an exported let",
      filename: FILE,
      code: "export let flag = false;\n",
      errors: [{ messageId: "moduleState" }],
    },
    {
      name: "a var nested in a module block",
      filename: FILE,
      code: "if (globalThis.x) {\n  var shared = new Map();\n}\n",
      errors: [{ messageId: "moduleState" }],
    },
    {
      name: "a module Map a function sets",
      filename: FILE,
      code: "const cache = new Map();\nexport const remember = (key, value) => {\n  cache.set(key, value);\n};\n",
      errors: [{ messageId: "moduleContainer", data: { name: "cache" } }],
    },
    {
      name: "a module array a function pushes to",
      filename: FILE,
      code: "export const log = [];\nexport function record(line) {\n  log.push(line);\n}\n",
      errors: [{ messageId: "moduleContainer", data: { name: "log" } }],
    },
    {
      name: "a module object a method assigns",
      filename: FILE,
      code: "const state = { count: 0 };\nexport const handler = {\n  fetch() {\n    state.count = state.count + 1;\n  },\n};\n",
      errors: [{ messageId: "moduleContainer", data: { name: "state" } }],
    },
    {
      name: "a nested member a function pushes to",
      filename: FILE,
      code: "const state = { items: [] };\nexport const add = (item) => state.items.push(item);\n",
      errors: [{ messageId: "moduleContainer", data: { name: "state" } }],
    },
    {
      name: "a computed key a function increments",
      filename: FILE,
      code: "const counts = {};\nexport const bump = (key) => {\n  counts[key]++;\n};\n",
      errors: [{ messageId: "moduleContainer", data: { name: "counts" } }],
    },
    {
      name: "a module Set a function deletes from",
      filename: FILE,
      code: "const seen = new Set();\nexport const forget = (value) => seen.delete(value);\n",
      errors: [{ messageId: "moduleContainer", data: { name: "seen" } }],
    },
    {
      name: "a key a function deletes",
      filename: FILE,
      code: "const table = {};\nexport const drop = (key) => {\n  delete table[key];\n};\n",
      errors: [{ messageId: "moduleContainer", data: { name: "table" } }],
    },
    {
      name: "a write behind a non-null assertion",
      filename: FILE,
      code: "const cache = new Map<string, number>();\nexport const put = (key: string) => {\n  cache!.set(key, 1);\n};\n",
      errors: [{ messageId: "moduleContainer", data: { name: "cache" } }],
    },
  ],
});

ruleTester.run("shared-waiters", sharedWaiters, {
  valid: [
    ...ownedCases,
    ...deferredCases,
    {
      name: "a service class's layer",
      filename: FILE,
      code: 'import { Context, Effect, Layer, Ref } from "effect";\nexport class Counter extends Context.Service<Counter, { readonly ref: Ref.Ref<number> }>()("Counter", {\n  make: Effect.gen(function* () {\n    const ref = yield* Ref.make(0);\n    return { ref };\n  }),\n}) {\n  static readonly layer = Layer.effect(this, this.make);\n  static readonly layerAt = (start: number) => Layer.effect(this, Effect.map(Ref.make(start), (ref) => ({ ref })));\n}\n',
    },
    {
      name: "a fiber forked inside a handler",
      filename: FILE,
      code: 'import { Effect } from "effect";\nexport default {\n  fetch() {\n    Effect.runFork(Effect.void);\n  },\n};\n',
    },
    {
      name: "a fiber forked in an instance field",
      filename: FILE,
      code: 'import * as Effect from "effect/Effect";\nexport class Owner {\n  fiber = Effect.runFork(Effect.void);\n}\n',
    },
    {
      name: "a same-named runFork that is not Effect's",
      filename: FILE,
      code: "const Effect = { runFork: () => 1 };\nexport const ordinary = Effect.runFork();\n",
    },
    {
      name: "a module effect run synchronously for a value",
      filename: FILE,
      code: 'import { Effect } from "effect";\nexport const value = Effect.runSync(Effect.succeed(1));\n',
    },
    {
      name: "a Ref made inside an Effect",
      filename: FILE,
      code: 'import * as Ref from "effect/Ref";\nexport const make = () => Ref.make(0);\n',
    },
    {
      name: "a Ref a Layer builds",
      filename: FILE,
      code: 'import * as Layer from "effect/Layer";\nimport * as Ref from "effect/Ref";\nexport const layer = Layer.effect(Tag, Ref.make(0));\n',
    },
    {
      name: "a Ref a Layer builds through the barrel",
      filename: FILE,
      code: 'import { Layer, Ref } from "effect";\nexport const layer = Layer.effect(Tag, Ref.make(0));\n',
    },
    {
      name: "a Durable Object instance field",
      filename: FILE,
      code: 'import { Deferred } from "effect";\nimport { DurableObject as Owner } from "cloudflare:workers";\nexport class State extends Owner {\n  pending = Deferred.makeUnsafe();\n}\n',
    },
    {
      name: "a same-named import from another library",
      filename: FILE,
      code: 'import { Queue } from "other-library";\nexport const ordinary = Queue.unbounded();\n',
    },
    {
      name: "a Deferred made inside a generator",
      filename: FILE,
      code: 'import * as Deferred from "effect/Deferred";\nimport * as Effect from "effect/Effect";\nexport const program = Effect.gen(function* () {\n  const gate = yield* Deferred.make();\n  return gate;\n});\n',
    },
  ],
  invalid: [
    ...sharedCases,
    ...eagerCases,
    {
      name: "a construction run before a Layer takes it",
      filename: FILE,
      code: 'import { Effect, Layer, Ref } from "effect";\nexport const layer = Layer.effect(Tag, Effect.succeed(Effect.runSync(Ref.make(0))));\n',
      errors: [{ messageId: "sharedWaiter" }],
    },
    {
      name: "a fiber forked in a module const",
      filename: FILE,
      code: 'import * as Effect from "effect/Effect";\nexport const fiber = Effect.runFork(Effect.never);\n',
      errors: [{ messageId: "moduleFiber" }],
    },
    {
      name: "a fiber forked in a top-level statement through the barrel",
      filename: FILE,
      code: 'import { Effect } from "effect";\nEffect.runFork(Effect.never);\n',
      errors: [{ messageId: "moduleFiber" }],
    },
    {
      name: "a callback run at module load",
      filename: FILE,
      code: 'import { runCallback } from "effect/Effect";\nimport * as Effect from "effect/Effect";\nexport const cancel = runCallback(Effect.never);\n',
      errors: [{ messageId: "moduleFiber" }],
    },
    {
      name: "a fiber forked with services at module load",
      filename: FILE,
      code: 'import { Context, Effect } from "effect";\nexport const fiber = Effect.runForkWith(Context.empty())(Effect.never);\n',
      errors: [{ messageId: "moduleFiber" }],
    },
    {
      name: "a callback run with services in a module block",
      filename: FILE,
      code: 'import { Context, Effect } from "effect";\nif (globalThis.x) {\n  Effect.runCallbackWith(Context.empty())(Effect.never, { onExit: () => {} });\n}\n',
      errors: [{ messageId: "moduleFiber" }],
    },
    {
      name: "a fiber forked in a static field",
      filename: FILE,
      code: 'import { Effect } from "effect";\nexport class Owner {\n  static fiber = Effect.runFork(Effect.never);\n}\n',
      errors: [{ messageId: "moduleFiber" }],
    },
    {
      name: "a destructured runFork at module level",
      filename: FILE,
      code: 'import { Effect } from "effect";\nconst { runFork } = Effect;\nexport const fiber = runFork(Effect.never);\n',
      errors: [{ messageId: "moduleFiber" }],
    },
    {
      name: "a module Deferred",
      filename: FILE,
      code: 'import * as Deferred from "effect/Deferred";\nexport const gate = Deferred.makeUnsafe();\n',
      errors: [{ messageId: "sharedWaiter" }],
    },
    {
      name: "a module Queue effect",
      filename: FILE,
      code: 'import { Queue } from "effect";\nexport const queue = Queue.unbounded();\n',
      errors: [{ messageId: "sharedWaiter" }],
    },
    {
      name: "a waiter run at module load",
      filename: FILE,
      code: 'import { Deferred, Effect } from "effect";\nexport const pending = Effect.runSync(Deferred.make());\n',
      errors: [{ messageId: "sharedWaiter" }],
    },
    {
      name: "an eager waiter handed to Layer.succeed",
      filename: FILE,
      code: 'import { Layer, Ref } from "effect";\nexport const layer = Layer.succeed(Tag, Ref.makeUnsafe(0));\n',
      errors: [{ messageId: "sharedWaiter" }],
    },
    {
      name: "an eager waiter handed to Layer.effect",
      filename: FILE,
      code: 'import { Layer, Ref } from "effect";\nexport const layer = Layer.effect(Tag, Ref.makeUnsafe(0));\n',
      errors: [{ messageId: "sharedWaiter" }],
    },
    {
      name: "a constructor imported by name",
      filename: FILE,
      code: 'import { make as construct } from "effect/Semaphore";\nexport const permits = construct(1);\n',
      errors: [{ messageId: "sharedWaiter" }],
    },
    {
      name: "a computed constructor name",
      filename: FILE,
      code: 'import * as PubSub from "effect/PubSub";\nexport const hub = PubSub["unbounded"]();\n',
      errors: [{ messageId: "sharedWaiter" }],
    },
    {
      name: "a destructured constructor",
      filename: FILE,
      code: 'import * as Latch from "effect/Latch";\nconst { makeUnsafe } = Latch;\nexport const latch = makeUnsafe();\n',
      errors: [{ messageId: "sharedWaiter" }],
    },
    {
      name: "a field of a class that is not a Durable Object",
      filename: FILE,
      code: 'import { Deferred } from "effect";\nexport class Other {\n  pending = Deferred.makeUnsafe();\n}\n',
      errors: [{ messageId: "sharedWaiter" }],
    },
    {
      name: "a static field of a Durable Object",
      filename: FILE,
      code: 'import { Deferred } from "effect";\nimport { DurableObject } from "cloudflare:workers";\nexport class Owner extends DurableObject {\n  static pending = Deferred.makeUnsafe();\n}\n',
      errors: [{ messageId: "sharedWaiter" }],
    },
    {
      name: "a module Cache",
      filename: FILE,
      code: 'import * as Cache from "effect/Cache";\nexport const cache = Cache.make({ lookup, capacity: 1 });\n',
      errors: [{ messageId: "sharedWaiter" }],
    },
  ],
});
