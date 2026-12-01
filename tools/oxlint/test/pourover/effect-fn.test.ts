import { noAnnotatedGenWrapper, noNestedYield, noScopedGenWrapper } from "../../pourover/effect-fn.ts";
import { ruleTester } from "../support/rule-tester.ts";

const FILE = "src/fixture.ts";

const EFFECT = `import * as Effect from "effect/Effect";`;

ruleTester.run("no-annotated-gen-wrapper", noAnnotatedGenWrapper, {
  valid: [
    {
      name: "a test callback with a return type",
      filename: FILE,
      code: `
        ${EFFECT}
        import { it } from "@effect/vitest";
        it.effect("ok", (): Effect.Effect<void> => Effect.gen(function* () { yield* Effect.void; }));
      `,
    },
    {
      name: "Effect.fnUntraced with Effect.gen.Return",
      filename: FILE,
      code: `
        ${EFFECT}
        export const bounded = Effect.fnUntraced(function* <E, R>(
          app: Effect.Effect<number, E, R>,
        ): Effect.gen.Return<number, E, R> {
          return yield* app;
        });
      `,
    },
    {
      name: "an annotated function returning a non-gen Effect",
      filename: FILE,
      code: `
        ${EFFECT}
        export const one = (count: number): Effect.Effect<number> => Effect.succeed(count);
      `,
    },
    {
      name: "an annotated function with more than a lone return",
      filename: FILE,
      code: `
        ${EFFECT}
        export const doubled = (count: number): Effect.Effect<number> => {
          const twice = count * 2;

          return Effect.gen(function* () {
            return yield* Effect.succeed(twice);
          });
        };
      `,
    },
    {
      name: "an unannotated wrapper, which effecttsgo/effect-fn-opportunity reports",
      filename: FILE,
      code: `
        ${EFFECT}
        export const submitOver = (count: number) =>
          Effect.gen(function* () {
            return yield* Effect.succeed(count);
          });
      `,
    },
    {
      name: "an annotated wrapper that pipes the gen",
      filename: FILE,
      code: `
        ${EFFECT}
        export const piped = (count: number): Effect.Effect<number> =>
          Effect.gen(function* () {
            return yield* Effect.succeed(count);
          }).pipe(Effect.withSpan("piped"));
      `,
    },
    {
      name: "an object getter, which is a property and not a function",
      filename: FILE,
      code: `
        ${EFFECT}
        export const counter = {
          get effect(): Effect.Effect<{ readonly value: number }> {
            return Effect.gen(function* () {
              const value = yield* Effect.succeed(1);

              return { value };
            });
          },
        };
      `,
    },
    {
      name: "a class getter",
      filename: FILE,
      code: `
        ${EFFECT}
        export class Counter {
          get effect(): Effect.Effect<number> {
            return Effect.gen(function* () { return 1; });
          }
        }
      `,
    },
    {
      name: "an async function, whose Promise contract fnUntraced would change",
      filename: FILE,
      code: `
        ${EFFECT}
        export const plan = async (count: number): Promise<Effect.Effect<number>> =>
          Effect.gen(function* () {
            const value = yield* Effect.succeed(count);

            return value + 1;
          });
      `,
    },
    {
      name: "a generator function",
      filename: FILE,
      code: `
        ${EFFECT}
        export const plans = function* (count: number): Generator<Effect.Effect<number>> {
          return Effect.gen(function* () { return count; });
        };
      `,
    },
    {
      name: "a gen on another module named Effect",
      filename: FILE,
      code: `
        import * as Effect from "./local.ts";
        export const local = (count: number): Effect.Local => Effect.gen(function* () { return count; });
      `,
    },
  ],
  invalid: [
    {
      name: "a generic wrapper with an explicit return type",
      filename: FILE,
      code: `
        ${EFFECT}
        export const withRequestBounds = <E, R>(
          app: Effect.Effect<number, E, R>,
        ): Effect.Effect<number, E, R> =>
          Effect.gen(function* () {
            return yield* app;
          });
      `,
      errors: [{ messageId: "wrapper", data: { name: "withRequestBounds" }, line: 3 }],
    },
    {
      name: "a block body with a lone return",
      filename: FILE,
      code: `
        ${EFFECT}
        export const submitOver = (count: number): Effect.Effect<{ readonly one: number }> => {
          return Effect.gen(function* () {
            const one = yield* Effect.succeed(count);

            return { one };
          });
        };
      `,
      errors: [{ messageId: "wrapper", data: { name: "submitOver" } }],
    },
    {
      name: "a function declaration, an object member and a class field under an alias",
      filename: FILE,
      code: `
        import * as Fx from "effect/Effect";
        export function targetsWatchedAt(next: number): Fx.Effect<number> {
          return Fx.gen(function* () { return next; });
        }
        export const helpers = { watch: (next: number): Fx.Effect<number> => Fx.gen(function* () { return next; }) };
        export class Probe {
          read = (next: number): Fx.Effect<number> => Fx.gen(function* () { return next; });
        }
      `,
      errors: [
        { messageId: "wrapper", data: { name: "targetsWatchedAt" }, line: 3 },
        { messageId: "wrapper", data: { name: "watch" }, line: 6 },
        { messageId: "wrapper", data: { name: "read" }, line: 8 },
      ],
    },
    {
      name: "an annotated class method, which shares the scoped rule's names",
      filename: FILE,
      code: `
        ${EFFECT}
        export class Probe {
          read(next: number): Effect.Effect<number> {
            return Effect.gen(function* () { return next; });
          }
        }
      `,
      errors: [{ messageId: "wrapper", data: { name: "read" }, line: 4 }],
    },
  ],
});

ruleTester.run("no-scoped-gen-wrapper", noScopedGenWrapper, {
  valid: [
    {
      name: "Effect.fnUntraced with Effect.scoped as its pipeline argument, as CaseErasure.test.ts writes it",
      filename: FILE,
      code: `
        ${EFFECT}
        export const runSequence = Effect.fnUntraced(function* (steps: ReadonlyArray<number>) {
          const total = yield* Effect.succeed(steps.length);

          return total;
        }, Effect.scoped);
      `,
    },
    {
      name: "an inner scoped region bound to a constant, as tools/proof/src/LocalRun.ts has",
      filename: FILE,
      code: `
        ${EFFECT}
        export const run = Effect.fnUntraced(function* () {
          const value = yield* Effect.scoped(Effect.gen(function* () { return 1; }));

          return value;
        });
      `,
    },
    {
      name: "a test body passed to a test function, as apps/infra/test/domain-placement.test.ts has",
      filename: FILE,
      code: `
        ${EFFECT}
        declare const test: (name: string, body: Effect.Effect<void>) => void;
        test("places", Effect.scoped(Effect.gen(function* () { yield* Effect.void; })));
      `,
    },
    {
      name: "an anonymous callback",
      filename: FILE,
      code: `
        ${EFFECT}
        export const all = Effect.forEach([1, 2], (n) => Effect.scoped(Effect.gen(function* () { return n; })));
      `,
    },
    {
      name: "a scoped body that is not a gen",
      filename: FILE,
      code: `
        ${EFFECT}
        declare const tryCut: (keep: boolean) => Effect.Effect<void>;
        export const run = (keep: boolean) => Effect.scoped(tryCut(keep));
      `,
    },
    {
      name: "a scoped gen that is piped, which is not the lone expression's shape",
      filename: FILE,
      code: `
        ${EFFECT}
        export const piped = (n: number) =>
          Effect.scoped(Effect.gen(function* () { return n; })).pipe(Effect.withSpan("piped"));
      `,
    },
    {
      name: "an annotated wrapper that pipes the gen, kept valid for no-annotated-gen-wrapper",
      filename: FILE,
      code: `
        ${EFFECT}
        export const piped = (count: number): Effect.Effect<number> =>
          Effect.gen(function* () {
            return yield* Effect.succeed(count);
          }).pipe(Effect.withSpan("piped"));
      `,
    },
    {
      name: "a bare gen body, which effect-fn-opportunity and no-annotated-gen-wrapper own",
      filename: FILE,
      code: `
        ${EFFECT}
        export const bare = (n: number) => Effect.gen(function* () { return n; });
        export const typed = (n: number): Effect.Effect<number> => Effect.gen(function* () { return n; });
      `,
    },
    {
      name: "a function with more than a lone return",
      filename: FILE,
      code: `
        ${EFFECT}
        export const run = (n: number) => {
          const twice = n * 2;

          return Effect.scoped(Effect.gen(function* () { return twice; }));
        };
      `,
    },
    {
      name: "an async function",
      filename: FILE,
      code: `
        ${EFFECT}
        export const plan = async (n: number) => Effect.scoped(Effect.gen(function* () { return n; }));
      `,
    },
    {
      name: "a scoped on another module named Effect",
      filename: FILE,
      code: `
        import * as Effect from "./local.ts";
        export const local = (n: number) => Effect.scoped(Effect.gen(function* () { return n; }));
      `,
    },
    {
      name: "a class getter, a setter's sibling and a computed method, which have no name to rewrite as a field",
      filename: FILE,
      code: `
        ${EFFECT}
        const key = "run";
        export class Probe {
          get opened() {
            return Effect.scoped(Effect.gen(function* () { return 1; }));
          }
          [key](n: number) {
            return Effect.scoped(Effect.gen(function* () { return n; }));
          }
        }
      `,
    },
    {
      name: "a type-only import of effect/Effect",
      filename: FILE,
      code: `
        import type * as Effect from "effect/Effect";
        declare const Fx: { scoped: (x: unknown) => unknown; gen: (f: unknown) => unknown };
        export const local = (n: number) => Fx.scoped(Fx.gen(function* () { return n; }));
      `,
    },
  ],
  invalid: [
    {
      name: "runSequence as P3 first wrote it, an arrow with no return type",
      filename: FILE,
      code: `
        ${EFFECT}
        const runSequence = (steps: ReadonlyArray<number>, reached: Set<string>) =>
          Effect.scoped(
            Effect.gen(function* () {
              reached.add("start");

              return yield* Effect.succeed(steps.length);
            }),
          );
        export { runSequence };
      `,
      errors: [{ messageId: "wrapper", data: { name: "runSequence" }, line: 3 }],
    },
    {
      name: "an arrow with a return type",
      filename: FILE,
      code: `
        ${EFFECT}
        export const run = (n: number): Effect.Effect<number> => Effect.scoped(Effect.gen(function* () { return n; }));
      `,
      errors: [{ messageId: "wrapper", data: { name: "run" } }],
    },
    {
      name: "a block body with a lone return, through a type assertion",
      filename: FILE,
      code: `
        ${EFFECT}
        export const run = (n: number) => {
          return (Effect.scoped(Effect.gen(function* () { return n; })) as Effect.Effect<number>);
        };
      `,
      errors: [{ messageId: "wrapper", data: { name: "run" } }],
    },
    {
      name: "a function declaration, an object member and a class field under an alias",
      filename: FILE,
      code: `
        import * as Fx from "effect/Effect";
        export function opened(n: number) {
          return Fx.scoped(Fx.gen(function* () { return n; }));
        }
        export const helpers = { open: (n: number) => Fx.scoped(Fx.gen(function* () { return n; })) };
        export class Probe {
          open = (n: number) => Fx.scoped(Fx.gen(function* () { return n; }));
        }
      `,
      errors: [
        { messageId: "wrapper", data: { name: "opened" }, line: 3 },
        { messageId: "wrapper", data: { name: "open" }, line: 6 },
        { messageId: "wrapper", data: { name: "open" }, line: 8 },
      ],
    },
    {
      name: "a class method and a static method, with and without a return type (review B2)",
      filename: FILE,
      code: `
        ${EFFECT}
        export class Probe {
          open(n: number) {
            return Effect.scoped(Effect.gen(function* () { return n; }));
          }
          static close(n: number): Effect.Effect<number> {
            return Effect.scoped(Effect.gen(function* () { return n; }));
          }
        }
      `,
      errors: [
        { messageId: "wrapper", data: { name: "open" }, line: 4 },
        { messageId: "wrapper", data: { name: "close" }, line: 7 },
      ],
    },
  ],
});

const inGen = (body: string): string => `
  ${EFFECT}
  declare const a: Effect.Effect<number>;
  declare const b: Effect.Effect<number>;
  declare const xs: Effect.Effect<ReadonlyArray<number>>;
  declare const ok: boolean;
  export const program = Effect.gen(function* () {
    ${body}
  });
`;

const nested = (body: string) => ({ code: inGen(body), errors: [{ messageId: "nested" }] });

ruleTester.run("no-nested-yield", noNestedYield, {
  valid: [
    { name: "a whole statement", filename: FILE, code: inGen("yield* a;") },
    { name: "a return", filename: FILE, code: inGen("return yield* a;") },
    { name: "a const initializer", filename: FILE, code: inGen("const one = yield* a;\nreturn one;") },
    { name: "a let initializer", filename: FILE, code: inGen("let one = yield* a;\none += 1;\nreturn one;") },
    { name: "a destructuring initializer", filename: FILE, code: inGen("const [first] = yield* xs;\nreturn first;") },
    {
      name: "the right of a plain assignment, to a name and to a member",
      filename: FILE,
      code: inGen("let one = 0;\none = yield* a;\nconst box = { one };\nbox.one = yield* b;\nreturn box;"),
    },
    {
      name: "a binding through a type assertion, a non-null assertion and satisfies",
      filename: FILE,
      code: inGen(
        "const one = (yield* a) as number;\nconst two = (yield* b)!;\nconst three = (yield* a) satisfies number;\nreturn one + two + three;",
      ),
    },
    {
      name: "Effect.fn with a nested Effect.gen in a callback",
      filename: FILE,
      code: `
        ${EFFECT}
        export const total = Effect.fn("total")(function* (values: ReadonlyArray<number>) {
          const doubled = yield* Effect.forEach(values, (value) =>
            Effect.gen(function* () {
              const twice = yield* Effect.succeed(value * 2);

              return twice;
            }),
          );

          return doubled;
        });
      `,
    },
    {
      name: "a plain assignment as a for initializer and update",
      filename: FILE,
      code: inGen("let one = 0;\nfor (one = yield* a; one < 3; one = yield* b) {}\nreturn one;"),
    },
    {
      name: "a binding through an angle-bracket type assertion",
      filename: FILE,
      code: inGen("const one = <number>(yield* a);\nreturn one;"),
    },
    {
      name: "a plain yield, which is not a delegate",
      filename: FILE,
      code: "export function* numbers() { const text = String(yield 1); return text; }",
    },
  ],
  invalid: [
    { name: "a call argument", filename: FILE, ...nested("return String(yield* a);") },
    {
      name: "a plain assignment inside a condition",
      filename: FILE,
      ...nested("let one = 0;\nif ((one = yield* a) > 0) {\n  return one;\n}\nreturn 0;"),
    },
    {
      name: "a plain assignment inside a call argument",
      filename: FILE,
      ...nested("let one = 0;\nreturn String((one = yield* a));"),
    },
    { name: "a call argument inside a const initializer", filename: FILE, ...nested("const text = String(yield* a);") },
    { name: "a constructor argument", filename: FILE, ...nested("return new Date(yield* a);") },
    { name: "a member object", filename: FILE, ...nested("return (yield* xs).length;") },
    { name: "a method call receiver", filename: FILE, ...nested("return (yield* a).toFixed(2);") },
    {
      name: "a call argument through a type assertion",
      filename: FILE,
      ...nested("return String((yield* a) as number);"),
    },
    { name: "a conditional test", filename: FILE, ...nested("return (yield* a) > 0 ? 1 : 2;") },
    { name: "a conditional branch", filename: FILE, ...nested("return ok ? yield* a : 0;") },
    { name: "a logical operand", filename: FILE, ...nested("return ok && (yield* a);") },
    { name: "a nullish operand", filename: FILE, ...nested("return (yield* a) ?? 0;") },
    { name: "a binary operand", filename: FILE, ...nested("return 1 + (yield* a);") },
    { name: "a template", filename: FILE, ...nested("return `${yield* a}`;") },
    { name: "an object literal", filename: FILE, ...nested("return { one: yield* a };") },
    { name: "an array literal", filename: FILE, ...nested("return [yield* a];") },
    { name: "an array spread", filename: FILE, ...nested("return [...(yield* xs)];") },
    { name: "an argument spread", filename: FILE, ...nested("return Math.max(...(yield* xs));") },
    { name: "an if condition", filename: FILE, ...nested("if ((yield* a) > 0) { return 1; }\nreturn 0;") },
    { name: "a while condition", filename: FILE, ...nested("while (yield* a) { break; }") },
    { name: "a for-of iterable", filename: FILE, ...nested("for (const x of yield* xs) { yield* Effect.log(x); }") },
    { name: "a switch discriminant", filename: FILE, ...nested("switch (yield* a) { default: return 0; }") },
    { name: "a throw", filename: FILE, ...nested("throw yield* a;") },
    { name: "a compound assignment", filename: FILE, ...nested("let one = 0;\none += yield* a;\nreturn one;") },
    {
      name: "a logical assignment",
      filename: FILE,
      ...nested("let one: number | undefined;\none ??= yield* a;\nreturn one;"),
    },
    {
      name: "a destructuring default",
      filename: FILE,
      ...nested("const { one = yield* a } = { one: undefined };\nreturn one;"),
    },
    {
      name: "another yield*, flagging only the inner one",
      filename: FILE,
      code: inGen("return yield* (yield* Effect.succeed(a));"),
      errors: [{ messageId: "nested", line: 8, column: 19 }],
    },
    {
      name: "each operand of a sequence",
      filename: FILE,
      code: inGen("(yield* a, yield* b);"),
      errors: [{ messageId: "nested" }, { messageId: "nested" }],
    },
    {
      name: "an Effect.fn body and a generator nested in a callback",
      filename: FILE,
      code: `
        ${EFFECT}
        export const total = Effect.fn("total")(function* (values: ReadonlyArray<number>) {
          const labels = yield* Effect.forEach(values, (value) =>
            Effect.gen(function* () {
              return String(yield* Effect.succeed(value));
            }),
          );

          return labels.join(",") + (yield* Effect.succeed("!"));
        });
      `,
      errors: [
        { messageId: "nested", line: 6 },
        { messageId: "nested", line: 10 },
      ],
    },
  ],
});
