import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

import { describe, expect, it } from "@effect/vitest";

import { fakeDurableObjectState } from "./fakeDurableObjectState.ts";

/** A fake whose observed events land in `seen`, with each gated section started on a later microtask. */
const observed = (seen: globalThis.Array<string>) =>
  fakeDurableObjectState("observed", {
    alarmSet: () => undefined,
    gateDied: () => void seen.push("gate died"),
    storageFailed: (method) => void seen.push(`storage ${method} failed`),
    later: (task) => void Promise.resolve().then(task),
    waitUntil: () => undefined,
  });

const outcome = <A>(call: () => Promise<A>) =>
  Effect.tryPromise({
    try: call,
    catch: (cause) => (Predicate.isError(cause) ? cause.message : "not an Error"),
  }).pipe(Effect.match({ onFailure: (message) => message, onSuccess: () => "succeeded" }));

describe("the in-process host's fake native state", () => {
  it.effect("reports a storage call that fails outside any gated section", () =>
    Effect.gen(function* () {
      const seen: globalThis.Array<string> = [];
      const fake = observed(seen);
      fake.close();

      const listed = yield* outcome(() => fake.native.storage.list({ limit: 1 }));

      expect({ listed: listed === "succeeded" ? listed : "refused", seen }).toStrictEqual({
        listed: "refused",
        seen: ["storage list failed"],
      });
    }),
  );

  it.effect("refuses a nested blockConcurrencyWhile, which it does not emulate, instead of waiting forever", () =>
    Effect.gen(function* () {
      const seen: globalThis.Array<string> = [];
      const fake = observed(seen);

      const nested = yield* outcome(() =>
        fake.native.blockConcurrencyWhile(() => fake.native.blockConcurrencyWhile(() => Promise.resolve("inner"))),
      );

      fake.close();

      expect({ nested, died: Array.contains(seen, "gate died") }).toStrictEqual({
        nested: "nested blockConcurrencyWhile is not emulated",
        died: true,
      });
    }),
  );
});
