import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { describe, expect, it } from "@effect/vitest";

import { FileTimingRecord, FileTimingsJson, type TimedFile, type TimedTask, fileTimingOf } from "../src/FileTiming.ts";

const ran = (startTime: number, duration: number) => ({ startTime, duration });

const test = (startTime: number, duration: number): TimedTask => ({ type: "test", result: ran(startTime, duration) });

describe("fileTimingOf", () => {
  it("splits a module's time into its beforeAll, its tests and its afterAll, describe blocks included", () => {
    // 1000: module starts; its beforeAll runs to 1300. A describe starts at 1300, its own beforeAll runs to 1400,
    // its two tests take 50 and 150, and its afterAll runs from 1600 to 1700. A last test at the module's level runs
    // from 1700 to 1720, and the module's afterAll from 1720 to 2000.
    const file: TimedFile = {
      type: "suite",
      filepath: "/repo/apps/infra/test/local/a.test.ts",
      collectDuration: 42,
      result: ran(1000, 1000),
      tasks: [{ type: "suite", result: ran(1300, 400), tasks: [test(1400, 50), test(1450, 150)] }, test(1700, 20)],
    };

    expect(fileTimingOf(file)).toEqual(
      Option.some({
        file: "/repo/apps/infra/test/local/a.test.ts",
        startTs: 1000,
        endTs: 2000,
        collectMs: 42,
        beforeAllMs: 400,
        testMs: 220,
        afterAllMs: 380,
      }),
    );
  });

  it("charges a suite whose tests never ran wholly to its beforeAll, and ignores a skipped test", () => {
    const file: TimedFile = {
      type: "suite",
      filepath: "/repo/b.test.ts",
      result: ran(5000, 250),
      tasks: [{ type: "test", result: {} }, { type: "test" }],
    };

    expect(
      Option.map(fileTimingOf(file), ({ collectMs, beforeAllMs, testMs, afterAllMs }) => [
        collectMs,
        beforeAllMs,
        testMs,
        afterAllMs,
      ]),
    ).toEqual(Option.some([0, 250, 0, 0]));
  });

  it("has no timing for a module that did not run", () => {
    expect(fileTimingOf({ type: "suite", filepath: "/repo/c.test.ts", tasks: [test(1, 1)] })).toEqual(Option.none());
  });
});

describe("FileTimingsJson", () => {
  it.effect("reads back what it writes, and refuses a timing that is missing or not a finite number", () =>
    Effect.gen(function* () {
      const timing = {
        file: "/repo/a.test.ts",
        startTs: 1,
        endTs: 2,
        collectMs: 0,
        beforeAllMs: 0.5,
        testMs: 0.25,
        afterAllMs: 0.25,
      };

      const text = yield* Schema.encodeEffect(FileTimingsJson)([timing]);
      const read = yield* Schema.decodeEffect(FileTimingsJson)(text);
      const decodes = Schema.decodeUnknownEffect(Schema.Array(FileTimingRecord));

      const { afterAllMs: _dropped, ...missing } = timing;

      const missingDecodes = yield* Effect.isSuccess(decodes([missing]));
      const textDecodes = yield* Effect.isSuccess(decodes([{ ...timing, testMs: "1" }]));
      const infiniteDecodes = yield* Effect.isSuccess(decodes([{ ...timing, beforeAllMs: Number.POSITIVE_INFINITY }]));
      const refused = { missing: missingDecodes, text: textDecodes, infinite: infiniteDecodes };

      expect({ read, refused }).toEqual({
        read: [timing],
        refused: { missing: false, text: false, infinite: false },
      });
    }),
  );
});
