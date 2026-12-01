/* oxlint-disable anti-slop/no-runtime-typeof, anti-slop/no-unknown-parameters -- this walks raw retained values that no schema describes, which is the point of the check. */
/**
 * Every canary reachable from `root` through own properties, enumerable or not, and Map and Set entries. Default JSON
 * rendering hides non-enumerable fields such as `Error.message` and masks redacted headers, so it cannot show what a
 * span or an error retains.
 */
import * as String from "effect/String";

export const retainedCanaries = (root: unknown, canaries: ReadonlyArray<string>): ReadonlyArray<string> => {
  const found = new Set<string>();
  const seen = new Set<object>();
  const pending: Array<unknown> = [root];

  while (pending.length > 0) {
    const value = pending.pop();

    if (typeof value === "string") {
      for (const canary of canaries) {
        if (String.includes(canary)(value)) {
          found.add(canary);
        }
      }
    } else if (value !== null && typeof value === "object" && !seen.has(value)) {
      seen.add(value);

      for (const key of Reflect.ownKeys(value)) {
        const descriptor = Reflect.getOwnPropertyDescriptor(value, key);

        pending.push(typeof key === "string" ? key : key.description);

        if (descriptor !== undefined && "value" in descriptor) {
          pending.push(descriptor.value);
        }
      }

      if (value instanceof Map) {
        pending.push(...value.keys(), ...value.values());
      } else if (value instanceof Set) {
        pending.push(...value.values());
      }
    }
  }

  return [...found].sort();
};
