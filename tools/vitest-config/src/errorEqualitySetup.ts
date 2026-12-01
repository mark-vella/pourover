import * as Predicate from "effect/Predicate";
import { expect } from "vitest";

const isIterableError = (value: unknown): value is Error => Predicate.isError(value) && Predicate.isIterable(value);

// Effect's errors are iterable, so `yield*` works on them. Vitest 5.0.5's `toEqual` runs `iterableEquality` before its
// error check (dist/chunks/index.aTZaPVhf.js:2017), and for two iterables of one constructor that compares only their
// items and enumerable entries (:1413-1415, :1473), so `isErrorEqual` (:1322, :1344) never compares a non-enumerable
// `name`, `message` or `cause`.
// This compares them as `isErrorEqual` does, the cause only when the expected error has one, and leaves the rest of the
// comparison to Vitest.

// The pairs whose causes are being compared, so a cause chain that leads back to its own error ends.
const comparing = new WeakMap<Error, WeakSet<Error>>();

expect.addEqualityTesters([
  function (actual, expected, testers) {
    if (!isIterableError(actual) || !isIterableError(expected)) {
      return undefined;
    }

    if (actual.name !== expected.name || actual.message !== expected.message) {
      return false;
    }

    const against = comparing.get(actual) ?? new WeakSet<Error>();

    if (expected.cause === undefined || against.has(expected)) {
      return undefined;
    }

    comparing.set(actual, against);
    against.add(expected);

    try {
      return this.equals(actual.cause, expected.cause, testers) ? undefined : false;
    } finally {
      against.delete(expected);
    }
  },
]);
