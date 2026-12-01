import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { describe, expect, it } from "@effect/vitest";

class Refused extends Schema.TaggedError<Refused, { readonly brand: unique symbol }>()("Refused", {
  reason: Schema.String,
  message: Schema.String,
}) {}

class Missing extends Schema.TaggedError<Missing, { readonly brand: unique symbol }>()("Missing", {
  reason: Schema.String,
  message: Schema.String,
}) {}

class Wrapped extends Schema.TaggedError<Wrapped, { readonly brand: unique symbol }>()("Wrapped", {
  cause: Schema.String,
}) {}

const refused = (message: string) => Refused.make({ reason: "closed", message });

/** `error` with a cause that is not enumerable, as a plain Error's is. */
const causedBy = <E extends Error>(error: E, cause: unknown) =>
  Object.defineProperty(error, "cause", { value: cause, enumerable: false });

/** An error whose cause is itself. */
const selfCaused = (message: string) => {
  const error = refused(message);

  return causedBy(error, error);
};

describe("errorEquality", () => {
  it("tells apart two tagged errors that differ only in their message", () => {
    expect(refused("no answer within 10s")).not.toEqual(refused("no answer within 20s"));
    expect(refused("no answer within 10s")).toEqual(refused("no answer within 10s"));
  });

  it("compares the message inside an object, an array, an Exit and a Cause", () => {
    expect({ error: refused("a") }).not.toEqual({ error: refused("b") });
    expect([refused("a")]).not.toEqual([refused("b")]);
    expect(Exit.fail(refused("a"))).not.toEqual(Exit.fail(refused("b")));
    expect(Cause.fail(refused("a"))).not.toEqual(Cause.fail(refused("b")));
    expect(Exit.fail(refused("a"))).toEqual(Exit.fail(refused("a")));
  });

  it("compares the message in toStrictEqual, toMatchObject and objectContaining", () => {
    expect(refused("a")).not.toStrictEqual(refused("b"));
    expect({ error: refused("a") }).not.toMatchObject({ error: refused("b") });
    expect({ error: refused("a") }).not.toEqual(expect.objectContaining({ error: refused("b") }));
    expect({ error: refused("a"), at: 1 }).toEqual(expect.objectContaining({ error: refused("a") }));
  });

  it("tells apart two tagged errors that differ only in their cause", () => {
    expect(Wrapped.make({ cause: "timeout" })).not.toEqual(Wrapped.make({ cause: "refused" }));
    expect(Wrapped.make({ cause: "timeout" })).toEqual(Wrapped.make({ cause: "timeout" }));
  });

  it("compares the cause only when the expected error has one, as Vitest compares a plain Error", () => {
    expect(causedBy(refused("a"), refused("x"))).not.toEqual(causedBy(refused("a"), refused("y")));
    expect(causedBy(refused("a"), refused("x"))).toEqual(causedBy(refused("a"), refused("x")));
    expect(causedBy(refused("a"), refused("x"))).toEqual(refused("a"));
    expect(refused("a")).not.toEqual(causedBy(refused("a"), refused("x")));
  });

  it("ends on a cause chain that leads back to its own error", () => {
    expect(selfCaused("a")).toEqual(selfCaused("a"));
    expect(selfCaused("a")).not.toEqual(selfCaused("b"));
  });

  it("still tells apart errors with the same message and another field or tag", () => {
    expect(Refused.make({ reason: "closed", message: "a" })).not.toEqual(
      Refused.make({ reason: "full", message: "a" }),
    );
    expect(refused("a")).not.toEqual(Missing.make({ reason: "closed", message: "a" }));
  });

  it("leaves other values to Vitest's own comparison", () => {
    expect(new Error("a")).not.toEqual(new Error("b"));
    expect(new Error("a")).toEqual(new Error("a"));
    expect(new Set(["a"])).toEqual(new Set(["a"]));
    expect({ message: "a" }).not.toEqual({ message: "b" });
    expect(refused("a")).toMatchObject({ reason: "closed" });
  });
});
