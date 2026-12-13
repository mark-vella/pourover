---
name: sequence-effects-with-gen
subject: TypeScript code that runs one Effect after another.
requirement: When two or more effects run in order and a later one reads an
  earlier one's result, such as an `Effect.flatMap`, `Effect.andThen` or
  `Effect.tap` whose callback reads its argument, or an effect chosen by
  `Option.match` and then continued, write the sequence as `Effect.gen` or
  `Effect.fn`, binding each result by name with `yield*`. Keep `pipe` for what
  wraps the whole effect or a single call, such as `provideService`, `match` or
  `catch` on its failure, `retry`, `timeout`, `withSpan` or `orDie`.
applicability: A pipeline whose steps only transform one effect's value or
  failure stays a pipe, such as `call.pipe(Effect.map(f), Effect.orDie)`. So
  does a single `flatMap` into one more call with nothing after it. This rule
  is about sequencing effects; `pipe-the-value-being-transformed` covers
  transforming a value.
purpose: Named bindings read top to bottom in the order the steps run. A
  flatMap chain hides each intermediate value in a callback parameter and
  mixes the sequence with the plumbing that wraps it.
---

```ts
// Avoid
Option.match(maybeCommandId, {
  onNone: () => MutationClient.newCommandId,
  onSome: Effect.succeed
}).pipe(
  Effect.flatMap((commandId) => client.verifyEmail(commandId, { token })),
  Effect.match({ onSuccess: toVerified, onFailure: toRefused }),
  Effect.map((verifyState) => CompletedVerifyEmail({ verifyState })),
  Effect.provideService(SecureRandom.SecureRandom, random)
)

// Prefer
Effect.gen(function*() {
  const commandId = yield* Option.match(maybeCommandId, {
    onNone: () => MutationClient.newCommandId,
    onSome: Effect.succeed
  })
  const verifyState = yield* client.verifyEmail(commandId, { token }).pipe(
    Effect.match({ onSuccess: toVerified, onFailure: toRefused })
  )

  return CompletedVerifyEmail({ verifyState })
}).pipe(Effect.provideService(SecureRandom.SecureRandom, random))
```
