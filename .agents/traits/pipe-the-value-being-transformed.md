---
name: pipe-the-value-being-transformed
subject: TypeScript data transformations with Effect.
requirement: Use a left-to-right pipeline when it keeps the value being
  transformed in focus, using data-last operations for its steps. Write one
  instead of nesting calls whenever one call's result is the data argument of
  another and either call takes other arguments, such as `pipe(rival,
  Run.advanceTo(tick), Run.turn(steer))` rather than
  `Run.turn(Run.advanceTo(rival, tick), steer)`. Give an application-owned
  function used as such a step a data-last form with `Function.dual`. Prefer a
  direct call when a pipe merely rearranges a single call.
applicability: A composition of one-argument calls, such as
  `Run.replay(Run.log(run))` or `Option.some(Run.replay(log))`, may stay
  nested. A call that builds a value rather than transforming one, such as
  `Effect.gen(...)` or `Canvas.Circle({...})`, is not a step. A single-step
  `pipe(value, fn(args))` stays when `fn` has no data-first overload (such as
  `Schema.decodeEffect(schema)` or `Array.sortBy(order)`), and
  `schema.pipe(Schema.optional)` stays for Schema field modifiers.
purpose: A reader can follow the data without mentally reversing calls or
  unwrapping ceremonial pipelines. Nesting separates each function from its
  other arguments, so `steer` ends up far from `Run.turn`.
---
```ts
export const turn: {
  (steer: Steer): (run: Run) => Run
  (run: Run, steer: Steer): Run
} = Function.dual(2, (run: Run, steer: Steer): Run => ...)

// Avoid
Run.turn(Run.advanceTo(rival, tick), steer)

// Prefer
pipe(rival, Run.advanceTo(tick), Run.turn(steer))
```
