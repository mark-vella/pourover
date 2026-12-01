import * as Array from "effect/Array";

import { definePlugin, defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

import { effectMember, effectNamespaces, namespaceImports } from "./effect-namespace.ts";
import { unwrap } from "./unwrap.ts";

type Node = ESTree.Node;

// The file's namespace imports of the modules a step's argument is read from.
type Names = {
  readonly effect: ReadonlySet<string>;
  readonly predicate: ReadonlySet<string>;
  readonly filter: ReadonlySet<string>;
  readonly cause: ReadonlySet<string>;
};

const NO_NAMES: Names = { effect: new Set(), predicate: new Set(), filter: new Set(), cause: new Set() };

const namesOf = (program: ESTree.Program): Names => ({
  effect: effectNamespaces(program),
  predicate: namespaceImports(program, "effect/Predicate"),
  filter: namespaceImports(program, "effect/Filter"),
  cause: namespaceImports(program, "effect/Cause"),
});

// Steps that see every failure before `Effect.orDie` turns it into a defect: each can log it, map it away or turn it
// into a value.
const SEES_EVERY_FAILURE = new Set([
  "tapError",
  "tapCause",
  "onError",
  "onExit",
  "catch",
  "catchEager",
  "catchCause",
  "exit",
  "result",
  "option",
  "match",
  "matchEager",
  "matchEffect",
  "matchCause",
  "matchCauseEager",
  "matchCauseEffect",
  "matchCauseEffectEager",
  "orElseSucceed",
  "ignore",
  "ignoreCause",
]);

// Steps that see only the tags their first argument names, or every other one through `catchTag`'s `orElse`.
const TAGGED = new Set(["catchTag", "tapErrorTag"]);

// Steps that see only the failures their first argument, a refinement or a filter of the error, lets through, or
// every other one through their `orElse`.
const REFINED = new Set(["catchIf", "catchFilter"]);

const TIMEOUT_TAG = "TimeoutError";

const FN_MEMBERS = new Set(["fn", "fnUntraced", "fnUntracedEager"]);

// `x.pipe(…)` only. `module-state.ts`'s `isPipe` also resolves a bare `pipe` imported from `effect/Function`; this rule
// leaves that out, because `effecttsgo/prefer-namespace-import` refuses the named import, so `Function.pipe(…)`, a
// member call, is the only form a commit can hold.
const isPipe = (call: ESTree.CallExpression): boolean => {
  const callee = unwrap(call.callee);

  return (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.property.type === "Identifier" &&
    callee.property.name === "pipe"
  );
};

// An `Effect.fn`-family call, curried (`Effect.fn("name")(body, …steps)`) or not, whose arguments after the body
// run in order over it.
const isFnCall = (names: Names, call: ESTree.CallExpression): boolean => {
  const callee = unwrap(call.callee);
  const member = effectMember(names.effect, callee);

  if (member !== undefined) {
    return FN_MEMBERS.has(member);
  }

  return callee.type === "CallExpression" && effectMember(names.effect, callee.callee) === "fn";
};

// Whether a timeout has run with no handler after it, at the end of `node`. Follows a pipe's receiver, so
// `x.pipe(Effect.timeout(d)).pipe(Effect.orDie)` counts, and the data-first `Effect.timeout(x, d)`.
const pendingAfter = (names: Names, node: Node): boolean => {
  const target = unwrap(node);

  if (target.type !== "CallExpression") {
    return false;
  }

  if (isPipe(target)) {
    const callee = unwrap(target.callee);
    const start = callee.type === "MemberExpression" && pendingAfter(names, callee.object);

    return Array.reduce(target.arguments, start, (pending, argument) => advance(names, pending, argument));
  }

  return effectMember(names.effect, target.callee) === "timeout" && target.arguments.length === 2;
};

type Step = "timeout" | "handler" | "orDie" | "other";

const isTimeoutTag = (node: Node | undefined): boolean => {
  if (node === undefined) {
    return false;
  }

  const tag = unwrap(node);

  return tag.type === "Literal" && tag.value === TIMEOUT_TAG;
};

// `"TimeoutError"`, or an array literal that holds it.
const namesTimeout = (node: Node | undefined): boolean => {
  const tags = node === undefined ? undefined : unwrap(node);

  if (tags?.type === "ArrayExpression") {
    return Array.some(tags.elements, (element) => element !== null && isTimeoutTag(element));
  }

  return isTimeoutTag(tags);
};

// An object literal with a static `TimeoutError` key, as `catchTags` takes.
const hasTimeoutCase = (node: Node | undefined): boolean => {
  const cases = node === undefined ? undefined : unwrap(node);

  return (
    cases?.type === "ObjectExpression" &&
    Array.some(
      cases.properties,
      (property) =>
        property.type === "Property" &&
        !property.computed &&
        ((property.key.type === "Identifier" && property.key.name === TIMEOUT_TAG) || isTimeoutTag(property.key)),
    )
  );
};

// A refinement or filter of the error that the rule reads as letting a `TimeoutError` through:
// `Predicate.isTagged("TimeoutError")`, `Filter.tagged("TimeoutError")` or `Cause.isTimeoutError`.
const matchesTimeout = (names: Names, node: Node | undefined): boolean => {
  if (node === undefined) {
    return false;
  }

  const refinement = unwrap(node);

  if (effectMember(names.cause, refinement) === "isTimeoutError") {
    return true;
  }

  if (refinement.type !== "CallExpression" || refinement.arguments.length !== 1) {
    return false;
  }

  const [tag] = refinement.arguments;

  const tagged =
    effectMember(names.predicate, refinement.callee) === "isTagged" ||
    effectMember(names.filter, refinement.callee) === "tagged";

  return tagged && isTimeoutTag(tag);
};

// Whether the data-last step `<Effect>.<member>(…arguments)` sees a `TimeoutError`.
const seesTimeout = (names: Names, member: string, args: ReadonlyArray<Node>): boolean => {
  if (SEES_EVERY_FAILURE.has(member)) {
    return true;
  }

  const [first, , orElse] = args;

  if (TAGGED.has(member)) {
    return namesTimeout(first) || (member === "catchTag" && orElse !== undefined);
  }

  if (member === "catchTags") {
    return hasTimeoutCase(first) || args.length > 1;
  }

  if (REFINED.has(member)) {
    return matchesTimeout(names, first) || orElse !== undefined;
  }

  return false;
};

const stepOf = (names: Names, argument: Node): Step => {
  const step = unwrap(argument);
  const bare = effectMember(names.effect, step);

  if (bare === "orDie") {
    return "orDie";
  }

  // A pipeable that takes the effect itself, as `Effect.exit` does.
  if (bare !== undefined) {
    return SEES_EVERY_FAILURE.has(bare) ? "handler" : "other";
  }

  // A pipeable function, such as `(effect, { source }) => Effect.tapErrorTag(effect, …)`, may log; it is trusted.
  if (step.type === "ArrowFunctionExpression" || step.type === "FunctionExpression") {
    return "handler";
  }

  if (step.type !== "CallExpression") {
    return "other";
  }

  const member = effectMember(names.effect, step.callee);

  // `Effect.timeout(d)` as a step, or a value that already ends in a pending timeout, such as the first argument of
  // `Function.pipe(Effect.timeout(x, d), Effect.orDie)`.
  if ((member === "timeout" && step.arguments.length === 1) || pendingAfter(names, step)) {
    return "timeout";
  }

  return member !== undefined && seesTimeout(names, member, step.arguments) ? "handler" : "other";
};

// Whether a timeout is still pending after `argument` runs: a timeout starts one, and a handler or a die ends it.
const advance = (names: Names, pending: boolean, argument: Node): boolean => {
  const step = stepOf(names, argument);

  return step === "timeout" || (step === "other" && pending);
};

export const logBeforeTimeoutDie = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        'Disallow an `Effect.timeout` that reaches `Effect.orDie` with no step between them that sees the `TimeoutError`, so a deadline never dies without a line naming what timed out. It reads one `.pipe(…)` argument list (a receiver that ends in a timeout included, as `x.pipe(Effect.timeout(d)).pipe(Effect.orDie)`), one `Effect.fn`, `fnUntraced` or `fnUntracedEager` argument list, and a data-first `Effect.orDie(Effect.timeout(x, d))` or `Effect.orDie(x.pipe(Effect.timeout(d)))`. A step that sees every failure counts: `Effect.tapError`, `tapCause`, `onError`, `onExit`, `catch`, `catchEager`, `catchCause`, `exit`, `result`, `option`, `match`, `matchEager`, `matchEffect`, `matchCause`, `matchCauseEager`, `matchCauseEffect`, `matchCauseEffectEager`, `orElseSucceed`, `ignore`, `ignoreCause`, and any inline function, such as `Effect.fn`\'s pipeable `(effect, args) => …`. A filtered step counts only when the rule reads it as seeing the timeout: `catchTag` or `tapErrorTag` whose first argument is the string literal `"TimeoutError"` or an array literal holding it; `catchTags` whose first argument is an object literal with a static `TimeoutError` key; `catchIf` or `catchFilter` whose first argument is `Predicate.isTagged("TimeoutError")`, `Filter.tagged("TimeoutError")` or `Cause.isTimeoutError`, each a namespace import; and `catchTag`, `catchTags`, `catchIf` or `catchFilter` with an `orElse` argument, which sees every other failure. Any other filtered step does not count, so a tag held in a constant, another tag, a refinement the rule cannot read and every `tapCauseIf`, `tapCauseFilter`, `onErrorIf`, `onErrorFilter`, `onExitIf`, `onExitFilter`, `catchCauseIf`, `catchCauseFilter`, `catchReason` and `catchReasons` is reported; suppress one that does see the timeout with its reason. A syntax check: it proves such a step is there, not that it logs, logs the client or logs at all, so a tap that logs nothing useful, a catch that dies or fails again, an `onExit` that does nothing and an inline function that is itself the timeout, such as `(e) => Effect.timeout(e, 1)`, pass. It does not see a timeout inside the `Effect.fn` body when only its pipeline dies (`Effect.fnUntraced(function* () { return yield* work.pipe(Effect.timeout(d)); }, Effect.orDie)`), a data-first step around the timeout (`Effect.orDie(Effect.map(Effect.timeout(work, d), f))`), a curried timeout applied (`Effect.timeout(d)(work).pipe(Effect.orDie)`), a die inside a called function or a named step, `timeoutOrElse` whose `orElse` dies, `Effect.timeoutOption` (which cannot fail at its deadline), a timeout and a die in two separate expressions joined through a variable, and an `Effect` that is not a namespace import of `effect/Effect` (a named import, a re-export or a local alias such as `const die = Effect.orDie`).',
    },
    messages: {
      silentDie:
        '`Effect.orDie` turns this deadline into a defect that names nothing. Log first, between the two: `(effect, args) => Effect.tapErrorTag(effect, "TimeoutError", () => Effect.logError("… timed out").pipe(Effect.annotateLogs({ … })))`, or map the timeout to a typed error with `Effect.catchTag`.',
    },
    schema: [],
  },
  create(context) {
    let names = NO_NAMES;

    return {
      Program(program) {
        names = namesOf(program);
      },
      CallExpression(call) {
        // The data-first die, `Effect.orDie(<a pending timeout>)`.
        if (effectMember(names.effect, call.callee) === "orDie") {
          const [argument] = call.arguments;

          if (call.arguments.length === 1 && argument !== undefined && pendingAfter(names, argument)) {
            context.report({ node: call, messageId: "silentDie" });
          }

          return;
        }

        const piped = isPipe(call);

        if (!piped && !isFnCall(names, call)) {
          return;
        }

        const callee = unwrap(call.callee);
        let pending = piped && callee.type === "MemberExpression" && pendingAfter(names, callee.object);

        for (const argument of call.arguments) {
          if (pending && stepOf(names, argument) === "orDie") {
            context.report({ node: argument, messageId: "silentDie" });
          }

          pending = advance(names, pending, argument);
        }
      },
    };
  },
});

// @public -- oxlint `jsPlugins` load this module's default export.
export default definePlugin({
  meta: { name: "pourover-effect-deadlines" },
  rules: {
    "log-before-timeout-die": logBeforeTimeoutDie,
  },
});
