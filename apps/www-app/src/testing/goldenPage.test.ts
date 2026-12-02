/// <reference types="vite/client" />
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as String from "effect/String";
import { describe, expect } from "vitest";

import { it } from "@effect/vitest";

import { GoldenPageMissing, goldenPage, loggedInPageSlot, loggedOutPageSlot } from "./goldenPage.ts";

const goldenFiles = import.meta.glob<string>(["./golden/account.html", "./golden/home.html"], {
  query: "?raw",
  import: "default",
  eager: true,
});

const account = goldenFiles["./golden/account.html"] ?? "";

const home = goldenFiles["./golden/home.html"] ?? "";

const firstLines = (markup: string) => Array.take(String.split(markup, "\n"), 2);

const reasonOf = (slot: string) =>
  goldenPage(account, slot).pipe(
    Effect.exit,
    Effect.map((exit) => Option.map(Exit.findErrorOption(exit), ({ reason }) => reason)),
  );

describe("goldenPage", () => {
  it.effect("takes the page from the slot its shell places it in, logged out and logged in", () =>
    Effect.gen(function* () {
      const loggedOut = yield* goldenPage(home, loggedOutPageSlot);
      const loggedIn = yield* goldenPage(account, loggedInPageSlot);

      expect({ loggedOut: firstLines(loggedOut), loggedIn: firstLines(loggedIn) }).toStrictEqual({
        loggedOut: ['<div class="max-w-4xl mx-auto px-4">', '  <div class="py-16 text-center">'],
        loggedIn: ['<div class="max-w-md mx-auto px-4">', '  <div class="bg-white p-8 rounded-xl shadow-lg">'],
      });
    }),
  );

  it.effect("fails unless the slot finds exactly one element holding exactly one page", () =>
    Effect.gen(function* () {
      const none = yield* reasonOf(loggedOutPageSlot);
      const many = yield* reasonOf(":scope > div > div > nav ~ main, :scope > div > div > nav");
      const twoPages = yield* reasonOf(":scope > div > div");

      expect([none, many, twoPages]).toStrictEqual([
        Option.some(`0 elements match ${loggedOutPageSlot}, holding 0 pages; a page needs exactly one of each`),
        Option.some(
          "2 elements match :scope > div > div > nav ~ main, :scope > div > div > nav, holding 0 pages; a page needs exactly one of each",
        ),
        Option.some("1 elements match :scope > div > div, holding 2 pages; a page needs exactly one of each"),
      ]);
    }),
  );

  it.effect("rebuilds a select with the option the file records as chosen, not its first", () =>
    Effect.gen(function* () {
      const select = [
        '<select value="b">',
        '  <option value="">',
        '    "None"',
        "  </option>",
        '  <option value="a">',
        '    "A"',
        "  </option>",
        '  <option selected="" value="b">',
        '    "B"',
        "  </option>",
        "</select>",
      ];

      const golden = Array.join(
        ["<title>x</title>", "<div>", ...Array.map(select, (line) => `  ${line}`), "</div>", ""],
        "\n",
      );

      const page = yield* goldenPage(golden, ":scope > div");

      expect(page).toBe(`${Array.join(select, "\n")}\n`);
    }),
  );

  it.effect("fails on a file that does not rebuild to itself", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(goldenPage(`<title>x</title>\n<div>\n  <p>\n</div>\n`, "div"));

      expect(Exit.findErrorOption(exit)).toStrictEqual(
        Option.some(
          GoldenPageMissing.make({ reason: "the golden file does not rebuild: an element that never closed" }),
        ),
      );
    }),
  );
});
