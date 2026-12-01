import * as Array from "effect/Array";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as String from "effect/String";
import { type CallExpression, Visitor, parseSync } from "oxc-parser";

type Span = { readonly start: number; readonly end: number };

type Case = Span & { readonly title: string; readonly isShot: boolean };

/** A screenshot a spec takes, and the case it is in: `None` outside any case, `Some(isShot: false)` in an untagged one. */
export type Shot = {
  readonly line: number;
  readonly call: "shoot" | "screenshot";
  readonly screen: Option.Option<string>;
  readonly inCase: Option.Option<Pick<Case, "title" | "isShot">>;
};

const isTestCall = ({ callee }: CallExpression) =>
  (callee.type === "Identifier" && callee.name === "test") ||
  (callee.type === "MemberExpression" &&
    callee.object.type === "Identifier" &&
    callee.object.name === "test" &&
    callee.property.type === "Identifier" &&
    (callee.property.name === "only" || callee.property.name === "fixme"));

// A case's details argument is an object whose `tag` is `SHOT` (`fixtures.ts`), alone or in an array.
const isShotTag = (node: CallExpression["arguments"][number]) => {
  if (node.type !== "ObjectExpression") {
    return false;
  }

  return Array.some(node.properties, (property) => {
    if (property.type !== "Property" || property.key.type !== "Identifier" || property.key.name !== "tag") {
      return false;
    }

    const tags = property.value.type === "ArrayExpression" ? property.value.elements : [property.value];

    return Array.some(tags, (tag) => tag?.type === "Identifier" && tag.name === "SHOT");
  });
};

const firstString = (node: CallExpression) =>
  Function.pipe(
    Array.head(node.arguments),
    Option.flatMap((first) =>
      first.type === "Literal" && Predicate.isString(first.value) ? Option.some(first.value) : Option.none(),
    ),
  );

const shotCall = ({ callee }: CallExpression): Option.Option<Shot["call"]> => {
  if (callee.type === "Identifier" && callee.name === "shoot") {
    return Option.some("shoot");
  }

  if (
    callee.type === "MemberExpression" &&
    callee.property.type === "Identifier" &&
    callee.property.name === "screenshot"
  ) {
    return Option.some("screenshot");
  }

  return Option.none();
};

const lineAt = (source: string, offset: number) => Array.length(String.split(String.slice(0, offset)(source), "\n"));

const encloses = (outer: Span, inner: Span) => outer.start <= inner.start && inner.end <= outer.end;

/**
 * Every screenshot one spec file takes, read from its parsed source, each with the innermost Playwright case around it.
 * `pnpm shots` runs only the cases tagged `SHOT`, and takes each screenshot through the `shoot` fixture, so a
 * screenshot outside a tagged case, or taken with `page.screenshot`, is one it would leave out.
 */
export const shotsIn = (path: string, source: string) => {
  const parsed = parseSync(path, source);

  if (Array.isReadonlyArrayNonEmpty(parsed.errors)) {
    return Result.fail(Array.map(parsed.errors, ({ message }) => message));
  }

  // The Visitor API is synchronous and returns nothing, so its callbacks append here.
  let cases: ReadonlyArray<Case> = [];
  let calls: ReadonlyArray<Span & Pick<Shot, "call" | "screen">> = [];

  new Visitor({
    CallExpression: (node) => {
      if (isTestCall(node)) {
        cases = Array.append(cases, {
          start: node.start,
          end: node.end,
          title: Option.getOrElse(firstString(node), () => "(untitled)"),
          isShot: Array.some(node.arguments, isShotTag),
        });
      }

      calls = Array.appendAll(
        calls,
        Option.toArray(
          Option.map(shotCall(node), (call) => ({ start: node.start, end: node.end, call, screen: firstString(node) })),
        ),
      );
    },
  }).visit(parsed.program);

  return Result.succeed(
    Array.map(calls, ({ start, end, call, screen }): Shot => ({
      line: lineAt(source, start),
      call,
      screen,
      inCase: Function.pipe(
        cases,
        Array.filter((testCase) => encloses(testCase, { start, end })),
        Array.last,
        Option.map(({ title, isShot }) => ({ title, isShot })),
      ),
    })),
  );
};
