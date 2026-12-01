import * as String from "effect/String";

import { describe, expect, it } from "@effect/vitest";

import { Coverage, ReceiptMissing } from "../src/LocalVerify.ts";
import { atomicHint, covered, receiptMissing } from "../src/messages.ts";

const bottom = String.repeat(40)("a");

const top = String.repeat(40)("b");

const middle = String.repeat(40)("c");

describe("covered", () => {
  it("adds the atomic hint when a descendant covers a pushed commit", () => {
    const lines = String.split("\n")(
      covered([
        Coverage.cases.Descendant.make({
          commit: bottom,
          refs: ["refs/heads/bottom"],
          descendant: top,
          descendantRefs: ["refs/heads/top"],
          key: "k",
        }),
        Coverage.cases.Own.make({ commit: top, refs: ["refs/heads/top"], key: "k" }),
      ]),
    );

    expect(lines).toEqual([
      `proof: ${bottom} (refs/heads/bottom) is covered by the passing local run of ${top} (refs/heads/top), pushed with it (receipt k.json); it has not run alone`,
      `proof: ${top} (refs/heads/top) is covered by its own passing local run (receipt k.json)`,
      "proof: a commit covered by a descendant is covered only if the descendant's ref lands in this push too. A push that is not atomic can land the lower ref while git or the server refuses the top's; push a stack with git push --atomic, which lands every ref or none.",
    ]);
  });

  it("adds no hint when every pushed commit has its own receipt", () => {
    const lines = String.split("\n")(
      covered([Coverage.cases.Own.make({ commit: top, refs: ["refs/heads/top"], key: "k" })]),
    );

    expect(lines).not.toContain(atomicHint);
  });
});

describe("receiptMissing", () => {
  it("names every pushed descendant that has no receipt of its own either", () => {
    const text = receiptMissing(
      ReceiptMissing.make({
        missing: [{ commit: bottom, key: "k", path: "/r/k.json", refs: [], descendants: [middle, top] }],
      }),
    );

    expect(text).toContain(
      `Pushed with it, with it as an ancestor, but with no receipt of its own either: ${middle}, ${top}. A run on the top of the stack covers every layer pushed with it.`,
    );
  });
});
