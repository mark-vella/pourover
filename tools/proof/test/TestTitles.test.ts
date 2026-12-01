import * as Array from "effect/Array";

import { describe, expect, it } from "@effect/vitest";

import { titlesOf } from "../src/TestTitles.ts";

const source = Array.join(
  [
    'import { describe, it } from "@effect/vitest";',
    'describe("a group, which names no test", () => {',
    '  it("a plain test", () => {});',
    "  it.effect('an Effect test', () => Effect.void);",
    "  it.effect(",
    '    "a long title split over " +',
    '      "two lines",',
    "    () => Effect.void,",
    "  );",
    "  it.effect.each([1, 2])(`the each title $0`, () => Effect.void);",
    '  it.layer(services)("a layer group, which names no test", (live) => {',
    '    live.effect("a test on the layer\'s alias", () => Effect.void);',
    "  });",
    "  it.effect(`built from ${name}`, () => Effect.void);",
    "  it.effect(scenario.title, () => Effect.void);",
    "  const layer = Layer.effect(Service, make);",
    '  test.describe("a Playwright group", () => {',
    '    test("a Playwright test", async () => {});',
    '    test.step("a step, which names no test", async () => {});',
    "  });",
    "});",
  ],
  "\n",
);

describe("titlesOf", () => {
  it("reads each test's own title, joins a split title, and counts a title built at run time", () => {
    expect(titlesOf({ file: "a.test.ts", source })).toEqual({
      titles: [
        "a plain test",
        "an Effect test",
        "a long title split over two lines",
        "the each title $0",
        "a test on the layer's alias",
        "a Playwright test",
      ],
      dynamic: 2,
      parseErrors: [],
    });
  });

  it("reads the curried and Playwright forms, and takes no group or annotation for a test", () => {
    const forms = Array.join(
      [
        'it.skipIf(onCi)("skipped on CI", () => {});',
        'it.runIf(onCi)("run on CI", () => {});',
        'it.for([1, 2])("for each row $0", ([row]) => {});',
        'it.effect.prop("holds for any number", [arbitrary], ([n]) => Effect.void);',
        'it.effect.skipIf(onCi)("an Effect test skipped on CI", () => Effect.void);',
        'test.fixme("a test to fix", async () => {});',
        'test.fail("a test that must fail", async () => {});',
        'test("a test with options", { tag: "@slow" }, async () => {});',
        'it.todo("a test still to write");',
        'test.describe.skip("a skipped group", () => {});',
        'test.describe.only("a focused group", () => {});',
        'describe.each([1, 2])("a group for row $0", () => {});',
        'test("an annotated test", async () => {',
        '  test.skip(onMobile, "not on mobile");',
        "  test.fixme();",
        "  test.slow();",
        "});",
      ],
      "\n",
    );

    expect(titlesOf({ file: "b.spec.ts", source: forms })).toEqual({
      titles: [
        "skipped on CI",
        "run on CI",
        "for each row $0",
        "holds for any number",
        "an Effect test skipped on CI",
        "a test to fix",
        "a test that must fail",
        "a test with options",
        "a test still to write",
        "an annotated test",
      ],
      dynamic: 0,
      parseErrors: [],
    });
  });

  it("reports a file that does not parse with the parser's message", () => {
    const broken = titlesOf({ file: "c.test.ts", source: 'it("one", () => {});\nit("two", () => {\n' });

    expect({ titles: broken.titles, failed: broken.parseErrors.length > 0 }).toEqual({ titles: [], failed: true });
    expect(broken.parseErrors[0]).toMatch(/\S/);
  });
});
