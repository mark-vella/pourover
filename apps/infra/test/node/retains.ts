import * as Array from "effect/Array";
import * as Predicate from "effect/Predicate";
import * as String from "effect/String";

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- a heap walk inspects whatever the retained graph holds; parsing it first would drop the fields it looks for.
export const retains = (root: unknown, text: string) => {
  const seen = new Set<unknown>();

  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- each reached value is arbitrary, as above.
  const visit = (value: unknown): boolean => {
    if (Predicate.isString(value)) {
      return String.includes(text)(value);
    }

    if (!Predicate.isObjectOrArray(value) || seen.has(value)) {
      return false;
    }

    seen.add(value);

    if (value instanceof URL) {
      return String.includes(text)(value.href);
    }

    if (value instanceof Map || value instanceof Set) {
      return Array.some([...value.entries()], (entry) => visit(entry));
    }

    return Array.some(Reflect.ownKeys(value), (key) => {
      const descriptor = Reflect.getOwnPropertyDescriptor(value, key);

      return (
        (Predicate.isString(key) && String.includes(text)(key)) || (descriptor !== undefined && visit(descriptor.value))
      );
    });
  };

  return visit(root);
};
