import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { describe, expect, it } from "@effect/vitest";

import { ProfileInput } from "../src/ProfileInput.ts";

const accepts = Schema.is(ProfileInput);

const named = (displayName: string) => ({ displayName, countryCode: "MT" });

describe("ProfileInput counts a display name in Unicode code points", () => {
  it.each([
    { name: "64 ASCII letters", displayName: String.repeat(64)("a"), accepted: true },
    { name: "65 ASCII letters", displayName: String.repeat(65)("a"), accepted: false },
    { name: "64 emoji, 128 UTF-16 code units", displayName: String.repeat(64)("😀"), accepted: true },
    { name: "65 emoji", displayName: String.repeat(65)("😀"), accepted: false },
    {
      name: "33 accented letters written as two code points each",
      displayName: String.repeat(33)("é"),
      accepted: false,
    },
    { name: "an empty name", displayName: "", accepted: false },
    { name: "a name with surrounding spaces", displayName: " Sam ", accepted: false },
  ])("$name: $accepted", ({ displayName, accepted }) => {
    expect(accepts(named(displayName))).toBe(accepted);
  });
});
