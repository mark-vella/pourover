import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, layer } from "@effect/vitest";

import { shotsIn } from "./shotCases.ts";
import { isShotFile, shotName } from "./shotName.ts";

// The test reads the specs' source. It sees a direct `shoot(…)` call, a direct `.screenshot(…)` member call and a
// `{ tag: SHOT }` on the case itself, in `*.spec.ts` files only. A computed member such as `page["screenshot"]`, an alias
// such as `const take = shoot`, a screenshot taken in a helper module, a tag set on `test.describe` and a screen name that
// is not a string literal all pass it unseen; a tagged case that takes no screenshot passes too.
const specShots = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = yield* path.fromFileUrl(new URL(".", import.meta.url));
  const files = yield* fs.readDirectory(folder);
  const specs = Function.pipe(files, Array.filter(String.endsWith(".spec.ts")), Array.sort(String.Order));

  return yield* Effect.forEach(
    specs,
    (file) =>
      Effect.gen(function* () {
        const source = yield* fs.readFileString(path.join(folder, file));

        const shots = yield* Result.match(shotsIn(file, source), {
          onFailure: (errors) => Effect.die(`${file} does not parse: ${Array.join(errors, "; ")}`),
          onSuccess: Effect.succeed,
        });

        return { file, shots };
      }),
    { concurrency: 1 },
  );
});

layer(NodeServices.layer, { excludeTestServices: true })("the screenshot cases `pnpm shots` runs", (it) => {
  it.effect("every screenshot a spec takes is the shoot fixture's, inside a case tagged SHOT", () =>
    Effect.gen(function* () {
      const specs = yield* specShots;

      const outside = Array.flatMap(specs, ({ file, shots }) =>
        Function.pipe(
          shots,
          Array.filter(({ call, inCase }) => call !== "shoot" || !Option.exists(inCase, ({ isShot }) => isShot)),
          Array.map(({ line, call, inCase }) => ({
            at: `${file}:${line}`,
            call,
            inCase: Option.getOrNull(Option.map(inCase, ({ title }) => title)),
          })),
        ),
      );

      expect(Array.flatMap(specs, ({ shots }) => shots).length).toBeGreaterThan(0);
      expect(
        outside,
        "take the screenshot with the `shoot` fixture inside a case tagged `{ tag: SHOT }` (apps/infra/test/browser/fixtures.ts), so `pnpm shots` writes it",
      ).toEqual([]);
    }),
  );

  it.effect("give each screen one case, so no two write the same file", () =>
    Effect.gen(function* () {
      const specs = yield* specShots;

      const named = Array.flatMap(specs, ({ file, shots }) =>
        Array.flatMap(shots, ({ line, screen }) =>
          Option.toArray(Option.map(screen, (name) => ({ name, at: `${file}:${line}` }))),
        ),
      );

      const repeated = Function.pipe(
        Array.groupBy(named, ({ name }) => name),
        Record.toEntries,
        Array.filter(([, uses]) => uses.length > 1),
        Array.map(([name, uses]) => ({ name, at: Array.map(uses, ({ at }) => at) })),
      );

      expect(
        repeated,
        "every case writes <width>-<screen>.png at both widths, so a repeated screen overwrites a file",
      ).toEqual([]);
    }),
  );

  it.effect("include the login screen", () =>
    Effect.gen(function* () {
      const specs = yield* specShots;
      const screens = Array.flatMap(specs, ({ shots }) => Array.flatMap(shots, ({ screen }) => Option.toArray(screen)));

      expect(screens).toContain("login");
    }),
  );
});

layer(NodeServices.layer, { excludeTestServices: true })("a screenshot's file name", (it) => {
  it.effect("is <width>-<screen>.png at 390 and 1440 px", () =>
    Effect.sync(() => {
      expect(shotName({ width: 390, screen: "login" })).toEqual(Result.succeed("390-login.png"));
      expect(shotName({ width: 1440, screen: "account-confirm-you" })).toEqual(
        Result.succeed("1440-account-confirm-you.png"),
      );
    }),
  );

  it.effect("refuses another width or a screen that is not kebab-case", () =>
    Effect.sync(() => {
      expect(shotName({ width: 800, screen: "login" })).toEqual(
        Result.fail("a screenshot is taken at 390 or 1440 px wide, not 800"),
      );
      expect(
        Array.map(["Login", "login refused", "login_refused", "-login", ""], (screen) =>
          Result.isFailure(shotName({ width: 390, screen })),
        ),
      ).toEqual([true, true, true, true, true]);
    }),
  );

  it.effect("is the one shape the command lists from shots/", () =>
    Effect.sync(() => {
      expect(
        Array.map(
          ["390-login.png", "1440-onboarding-expired.png", "800-login.png", "390-login.jpg", "notes.txt"],
          isShotFile,
        ),
      ).toEqual([true, true, false, false, false]);
    }),
  );
});
