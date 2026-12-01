import { logBeforeTimeoutDie } from "../../pourover/effect-deadlines.ts";
import { ruleTester } from "../support/rule-tester.ts";

const FILE = "src/fixture.ts";

const EFFECT = `import * as Effect from "effect/Effect";\ndeclare const work: Effect.Effect<number, "Failed">;`;

const silentDie = [{ messageId: "silentDie" }];

ruleTester.run("log-before-timeout-die", logBeforeTimeoutDie, {
  valid: [
    {
      name: "AccountWrite.policy.ts:75-82, a pipeable tapErrorTag between the timeout and the die",
      filename: FILE,
      code: `
        ${EFFECT}
        export const handle = Effect.fn(
          function* (input: { readonly source: { readonly id: string } }) {
            return yield* work;
          },
          Effect.timeout("50 seconds"),
          (effect, { source }) =>
            Effect.tapErrorTag(effect, "TimeoutError", () =>
              Effect.logError("Account write delivery timed out").pipe(Effect.annotateLogs({ userId: source.id })),
            ),
          Effect.orDie,
        );
      `,
    },
    {
      name: "a tapErrorTag step in a pipe",
      filename: FILE,
      code: `
        ${EFFECT}
        export const bounded = work.pipe(
          Effect.timeout("4 seconds"),
          Effect.tapErrorTag("TimeoutError", () => Effect.logError("timed out")),
          Effect.orDie,
        );
      `,
    },
    {
      name: "each logging or mapping step between them",
      filename: FILE,
      code: `
        ${EFFECT}
        export const a = work.pipe(Effect.timeout(1), Effect.tapError(Effect.logError), Effect.orDie);
        export const b = work.pipe(Effect.timeout(1), Effect.tapCause(Effect.logError), Effect.orDie);
        export const c = work.pipe(Effect.timeout(1), Effect.onError(Effect.logError), Effect.orDie);
        export const d = work.pipe(Effect.timeout(1), Effect.catchTag("TimeoutError", () => Effect.succeed(0)), Effect.orDie);
        export const e = work.pipe(Effect.timeout(1), Effect.catchTags({ TimeoutError: () => Effect.succeed(0) }), Effect.orDie);
        export const f = work.pipe(Effect.timeout(1), Effect.catch(() => Effect.succeed(0)), Effect.orDie);
        export const g = work.pipe(Effect.timeout(1), Effect.catchCause(() => Effect.succeed(0)), Effect.orDie);
      `,
    },
    {
      name: "a timeout mapped to a typed error and no die, as ActorLookup.ts has",
      filename: FILE,
      code: `
        ${EFFECT}
        export const lookup = work.pipe(Effect.timeout("4 seconds"), Effect.catchTag("TimeoutError", () => Effect.fail("Unreachable" as const)));
      `,
    },
    {
      name: "a die with no timeout before it",
      filename: FILE,
      code: `
        ${EFFECT}
        export const died = work.pipe(Effect.orDie, Effect.timeout(1));
        export const handle = Effect.fnUntraced(function* () { return yield* work; }, Effect.orDie);
      `,
    },
    {
      name: "a timeout in one pipe and a die in another expression",
      filename: FILE,
      code: `
        ${EFFECT}
        const bounded = work.pipe(Effect.timeout(1));
        export const died = bounded.pipe(Effect.orDie);
      `,
    },
    {
      name: "timeoutOption, which cannot fail at its deadline, as tools/proof/src/processes.ts has",
      filename: FILE,
      code: `
        ${EFFECT}
        export const left = work.pipe(Effect.timeoutOption(1), Effect.orDie);
      `,
    },
    {
      name: "timeoutOrElse whose orElse dies, which names its own defect",
      filename: FILE,
      code: `
        ${EFFECT}
        export const bounded = work.pipe(Effect.timeoutOrElse({ duration: 1, orElse: () => Effect.die("no answer") }), Effect.orDie);
      `,
    },
    {
      name: "a timeout followed by ignore, as a capture harness waits",
      filename: FILE,
      code: `
        ${EFFECT}
        export const waited = work.pipe(Effect.timeout(1), Effect.ignore);
      `,
    },
    {
      name: "a die on another module named Effect",
      filename: FILE,
      code: `
        import * as Effect from "./local.ts";
        declare const work: { pipe: (...steps: ReadonlyArray<unknown>) => unknown };
        export const died = work.pipe(Effect.timeout(1), Effect.orDie);
      `,
    },
    {
      name: "a timeout with a die after a handler that clears it",
      filename: FILE,
      code: `
        ${EFFECT}
        export const twice = work.pipe(Effect.timeout(1), Effect.tapError(Effect.logError), Effect.orDie, Effect.orDie);
      `,
    },
    {
      name: "a tagged step that names TimeoutError in a list, or handles the rest with orElse",
      filename: FILE,
      code: `
        ${EFFECT}
        export const a = work.pipe(Effect.timeout(1), Effect.catchTag(["Failed", "TimeoutError"], () => Effect.succeed(0)), Effect.orDie);
        export const b = work.pipe(Effect.timeout(1), Effect.tapErrorTag(["Failed", "TimeoutError"], Effect.logError), Effect.orDie);
        export const c = work.pipe(Effect.timeout(1), Effect.catchTag("Failed", () => Effect.succeed(0), () => Effect.succeed(1)), Effect.orDie);
        export const d = work.pipe(Effect.timeout(1), Effect.catchTags({ "TimeoutError": () => Effect.succeed(0) }), Effect.orDie);
        export const e = work.pipe(Effect.timeout(1), Effect.catchTags({ Failed: () => Effect.succeed(0) }, () => Effect.succeed(1)), Effect.orDie);
      `,
    },
    {
      name: "a catchIf or catchFilter whose refinement the rule reads as matching the timeout, or with orElse",
      filename: FILE,
      code: `
        ${EFFECT}
        import * as Cause from "effect/Cause";
        import * as Filter from "effect/Filter";
        import * as Predicate from "effect/Predicate";
        declare const isFailed: (e: unknown) => e is "Failed";
        export const a = work.pipe(Effect.timeout(1), Effect.catchIf(Predicate.isTagged("TimeoutError"), () => Effect.succeed(0)), Effect.orDie);
        export const b = work.pipe(Effect.timeout(1), Effect.catchIf(Cause.isTimeoutError, () => Effect.succeed(0)), Effect.orDie);
        export const c = work.pipe(Effect.timeout(1), Effect.catchFilter(Filter.tagged("TimeoutError"), () => Effect.succeed(0)), Effect.orDie);
        export const d = work.pipe(Effect.timeout(1), Effect.catchIf(isFailed, () => Effect.succeed(0), () => Effect.succeed(1)), Effect.orDie);
      `,
    },
    {
      name: "a step that turns the failure into a value or handles every failure",
      filename: FILE,
      code: `
        ${EFFECT}
        declare const next: (x: unknown) => Effect.Effect<number, "Next">;
        export const a = work.pipe(Effect.timeout(1), Effect.exit, Effect.flatMap(next), Effect.orDie);
        export const b = work.pipe(Effect.timeout(1), Effect.result, Effect.flatMap(next), Effect.orDie);
        export const c = work.pipe(Effect.timeout(1), Effect.option, Effect.orDie);
        export const d = work.pipe(
          Effect.timeout(1),
          Effect.matchEffect({ onFailure: (e) => Effect.logError("t", e).pipe(Effect.andThen(Effect.fail(e))), onSuccess: Effect.succeed }),
          Effect.orDie,
        );
        export const e = work.pipe(Effect.timeout(1), Effect.catchEager(() => Effect.succeed(0)), Effect.orDie);
        export const f = work.pipe(Effect.timeout(1), Effect.orElseSucceed(() => 0), Effect.orDie);
        export const g = work.pipe(Effect.timeout(1), Effect.match({ onFailure: () => 0, onSuccess: (n) => n }), Effect.orDie);
        export const h = work.pipe(Effect.timeout(1), Effect.ignore, Effect.orDie);
      `,
    },
  ],
  invalid: [
    {
      name: "ReminderDelivery.policy.ts:43-44 as it was, a timeout then a die in an Effect.fn",
      filename: FILE,
      code: `
        ${EFFECT}
        export const handle = Effect.fn(
          function* () {
            return yield* work;
          },
          Effect.timeout("9 seconds"),
          Effect.orDie,
        );
      `,
      errors: [{ messageId: "silentDie", line: 9 }],
    },
    {
      name: "DrillLog.ts:135 as it was, a timeout then a die in one pipe",
      filename: FILE,
      code: `
        ${EFFECT}
        export const record = work.pipe(Effect.withSpan("record"), Effect.timeout("4 seconds"), Effect.orDie);
      `,
      errors: silentDie,
    },
    {
      name: "a step that sees no failure between them",
      filename: FILE,
      code: `
        ${EFFECT}
        export const bounded = work.pipe(Effect.timeout(1), Effect.map((n) => n + 1), Effect.withSpan("bounded"), Effect.orDie);
      `,
      errors: silentDie,
    },
    {
      name: "a handler before the timeout, not after it",
      filename: FILE,
      code: `
        ${EFFECT}
        export const bounded = work.pipe(Effect.tapError(Effect.logError), Effect.timeout(1), Effect.orDie);
      `,
      errors: silentDie,
    },
    {
      name: "Effect.fn curried with a name, Effect.fnUntraced and fnUntracedEager",
      filename: FILE,
      code: `
        ${EFFECT}
        export const a = Effect.fn("a")(function* () { return yield* work; }, Effect.timeout(1), Effect.orDie);
        export const b = Effect.fnUntraced(function* () { return yield* work; }, Effect.timeout(1), Effect.orDie);
        export const c = Effect.fnUntracedEager(function* () { return yield* work; }, Effect.timeout(1), Effect.orDie);
      `,
      errors: [{ messageId: "silentDie" }, { messageId: "silentDie" }, { messageId: "silentDie" }],
    },
    {
      name: "a timeout and a die split across two chained pipes",
      filename: FILE,
      code: `
        ${EFFECT}
        export const bounded = work.pipe(Effect.timeout(1)).pipe(Effect.orDie);
      `,
      errors: silentDie,
    },
    {
      name: "the data-first forms",
      filename: FILE,
      code: `
        ${EFFECT}
        export const a = Effect.orDie(Effect.timeout(work, 1));
        export const b = Effect.timeout(work, 1).pipe(Effect.orDie);
        export const c = Effect.orDie(work.pipe(Effect.timeout(1)));
      `,
      errors: [{ messageId: "silentDie" }, { messageId: "silentDie" }, { messageId: "silentDie" }],
    },
    {
      name: "a pipe from effect/Function",
      filename: FILE,
      code: `
        ${EFFECT}
        import * as Function from "effect/Function";
        export const bounded = Function.pipe(work, Effect.timeout(1)).pipe(Effect.orDie);
      `,
      errors: silentDie,
    },
    {
      name: "a tagged step for another tag, which the TimeoutError passes untouched (reviews B1 and E1)",
      filename: FILE,
      code: `
        ${EFFECT}
        export const a = work.pipe(Effect.timeout(1), Effect.catchTag("Failed", () => Effect.succeed(0)), Effect.orDie);
        export const b = work.pipe(Effect.timeout(1), Effect.tapErrorTag("Failed", () => Effect.logError("f")), Effect.orDie);
        export const c = work.pipe(Effect.timeout(1), Effect.catchTags({ Failed: () => Effect.succeed(0) }), Effect.orDie);
        export const d = work.pipe(Effect.timeout(1), Effect.catchTag(["Failed"], () => Effect.succeed(0)), Effect.orDie);
      `,
      errors: [
        { messageId: "silentDie" },
        { messageId: "silentDie" },
        { messageId: "silentDie" },
        { messageId: "silentDie" },
      ],
    },
    {
      name: "a tag the rule cannot read, from a constant",
      filename: FILE,
      code: `
        ${EFFECT}
        const tag = "TimeoutError" as const;
        export const a = work.pipe(Effect.timeout(1), Effect.catchTag(tag, () => Effect.succeed(0)), Effect.orDie);
      `,
      errors: silentDie,
    },
    {
      name: "a catchIf or catchFilter whose refinement does not match the timeout or cannot be read (review E1, B1's D08)",
      filename: FILE,
      code: `
        ${EFFECT}
        import * as Filter from "effect/Filter";
        import * as Predicate from "effect/Predicate";
        declare const isTimeout: (e: unknown) => boolean;
        export const a = work.pipe(Effect.timeout(1), Effect.catchIf(Predicate.isTagged("Failed"), () => Effect.succeed(0)), Effect.orDie);
        export const b = work.pipe(Effect.timeout(1), Effect.catchIf((e) => e === "Failed", () => Effect.succeed(0)), Effect.orDie);
        export const c = work.pipe(Effect.timeout(1), Effect.catchFilter(Filter.tagged("Failed"), () => Effect.succeed(0)), Effect.orDie);
        export const d = work.pipe(Effect.timeout(1), Effect.catchIf(isTimeout, () => Effect.succeed(0)), Effect.orDie);
      `,
      errors: [
        { messageId: "silentDie" },
        { messageId: "silentDie" },
        { messageId: "silentDie" },
        { messageId: "silentDie" },
      ],
    },
    {
      name: "a cause or exit step filtered by a predicate the rule does not read",
      filename: FILE,
      code: `
        ${EFFECT}
        import * as Cause from "effect/Cause";
        export const a = work.pipe(Effect.timeout(1), Effect.tapCauseIf(Cause.hasInterrupts, Effect.logError), Effect.orDie);
        export const b = work.pipe(Effect.timeout(1), Effect.catchCauseIf(Cause.hasInterruptsOnly, () => Effect.succeed(0)), Effect.orDie);
        export const c = work.pipe(Effect.timeout(1), Effect.onErrorIf(Cause.hasInterrupts, () => Effect.void), Effect.orDie);
      `,
      errors: [{ messageId: "silentDie" }, { messageId: "silentDie" }, { messageId: "silentDie" }],
    },
    {
      name: "under an alias, through a type assertion",
      filename: FILE,
      code: `
        import * as Fx from "effect/Effect";
        declare const work: Fx.Effect<number>;
        export const bounded = work.pipe(Fx.timeout(1), (Fx.orDie as typeof Fx.orDie));
      `,
      errors: silentDie,
    },
  ],
});
