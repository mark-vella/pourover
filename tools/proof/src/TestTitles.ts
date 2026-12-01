import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as String from "effect/String";
import * as Oxc from "oxc-parser";

// What the source of one test file says its tests are called. `dynamic` counts the tests whose title is not a string
// in the source, such as a template with an expression or a variable: a plan cell cannot cite those by title.
// `parseErrors` holds the parser's messages for a file that does not parse, whose titles cannot be trusted.
export type FileTitles = {
  readonly titles: ReadonlyArray<string>;
  readonly dynamic: number;
  readonly parseErrors: ReadonlyArray<string>;
};

// The methods that declare one test on Vitest's `it` and `test`, Effect's `it.effect` and its aliases inside
// `it.layer`, and Playwright's `test`.
const testMethods = new Set([
  "effect",
  "live",
  "scoped",
  "scopedLive",
  "only",
  "skip",
  "todo",
  "fails",
  "concurrent",
  "sequential",
  "prop",
  "fixme",
  "fail",
]);

// The methods that return the function that declares the test: `it.each(rows)("title", body)`, and the same for
// `for`, `skipIf` and `runIf`.
const curriedMethods = new Set(["each", "for", "skipIf", "runIf"]);

const testFunctions = new Set(["it", "test"]);

type Callee = Oxc.CallExpression["callee"];

type Argument = Oxc.CallExpression["arguments"][number];

// The names along a callee's member chain, root first: `test.describe.skip` is ["test", "describe", "skip"].
const chainOf = (callee: Callee): ReadonlyArray<string> | undefined => {
  if (callee.type === "Identifier") {
    return [callee.name];
  }

  if (callee.type !== "MemberExpression" || callee.computed || callee.property.type !== "Identifier") {
    return undefined;
  }

  const object = chainOf(callee.object);

  return object === undefined ? undefined : Array.append(object, callee.property.name);
};

// A test's receiver is `it`, `test` or a lowercase alias of one; an uppercase root is a module, as in `Layer.effect`.
const isLowercase = (name: string) => String.toLowerCase(String.slice(0, 1)(name)) === String.slice(0, 1)(name);

// A member chain that declares a test: a lowercase root, then only test methods, the last one present. A chain that
// names `describe` anywhere declares a group, as `test.describe.skip` does, and names no test.
const declaresThrough = (chain: ReadonlyArray<string>, last: ReadonlySet<string>) => {
  const [root = "", ...methods] = chain;

  return Option.match(Array.last(methods), {
    onNone: () => testFunctions.has(root),
    onSome: (method) =>
      isLowercase(root) &&
      root !== "describe" &&
      last.has(method) &&
      Array.every(Array.dropRight(methods, 1), (inner) => testMethods.has(inner) || curriedMethods.has(inner)),
  });
};

const declaresTest = (callee: Callee): boolean => {
  if (callee.type === "CallExpression") {
    const chain = chainOf(callee.callee);

    return chain !== undefined && chain.length > 1 && declaresThrough(chain, curriedMethods);
  }

  const chain = chainOf(callee);

  return chain !== undefined && declaresThrough(chain, testMethods);
};

const isString = (argument: Argument | undefined) =>
  (argument?.type === "Literal" && Predicate.isString(argument.value)) || argument?.type === "TemplateLiteral";

// A declaration has a body after its title, a function or an Effect, except `todo`. Playwright's annotations,
// such as `test.skip(condition, "why")` or `test.fixme()` inside a test, have none, or a description in its place.
const hasBody = (callee: Callee, args: ReadonlyArray<Argument>) => {
  const chain = callee.type === "CallExpression" ? undefined : chainOf(callee);

  if (chain !== undefined && Option.getOrUndefined(Array.last(chain)) === "todo") {
    return Array.isReadonlyArrayNonEmpty(args);
  }

  const body = Option.getOrUndefined(Array.get(args, 1));

  return body !== undefined && !isString(body);
};

// A string literal, a template with no expression, or a `+` of those, as a long title is often split over lines.
const staticTitle = (argument: Argument | undefined): string | undefined => {
  if (argument?.type === "Literal" && Predicate.isString(argument.value)) {
    return argument.value;
  }

  if (argument?.type === "TemplateLiteral" && Array.isReadonlyArrayEmpty(argument.expressions)) {
    return Option.getOrUndefined(Array.head(argument.quasis))?.value.cooked ?? undefined;
  }

  if (argument?.type === "BinaryExpression" && argument.operator === "+") {
    const left = staticTitle(argument.left);
    const right = staticTitle(argument.right);

    return left === undefined || right === undefined ? undefined : `${left}${right}`;
  }

  return undefined;
};

export const titlesOf = ({ file, source }: { readonly file: string; readonly source: string }): FileTitles => {
  const parsed = Oxc.parseSync(file, source, {
    lang: String.endsWith(".tsx")(file) ? "tsx" : "ts",
    sourceType: "module",
  });

  let titles: ReadonlyArray<string> = [];
  let dynamic = 0;

  new Oxc.Visitor({
    CallExpression: (call) => {
      if (!declaresTest(call.callee) || !hasBody(call.callee, call.arguments)) {
        return;
      }

      const title = staticTitle(Array.head(call.arguments).pipe(Option.getOrUndefined));

      if (title === undefined) {
        dynamic += 1;
      } else {
        titles = Array.append(titles, title);
      }
    },
  }).visit(parsed.program);

  return { titles, dynamic, parseErrors: Array.map(parsed.errors, (error) => error.message) };
};

export const readTitles = Effect.fn("Proof.readTitles")(function* ({
  root,
  file,
}: {
  readonly root: string;
  readonly file: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const source = yield* fs.readFileString(path.join(root, file));

  return titlesOf({ file, source });
});
