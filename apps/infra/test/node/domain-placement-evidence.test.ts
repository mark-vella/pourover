import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import { describe, expect, it } from "@effect/vitest";

import { makeEvidence } from "../domain-placement/Evidence.ts";

describe("placement evidence", () => {
  it.effect("records when each step runs, including reused effects built before work", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000);
      const { ledger, note } = yield* makeEvidence();
      const started = note("started");
      const destroy = note("destroy", { owned: ["synthetic"] });
      yield* TestClock.setTime(2_000);
      yield* started;
      yield* TestClock.setTime(5_000);
      yield* destroy;
      yield* TestClock.setTime(7_000);
      yield* destroy;
      const entries = yield* Ref.get(ledger);
      expect(entries).toEqual([
        { at: "1970-01-01T00:00:02.000Z", step: "started", detail: null },
        { at: "1970-01-01T00:00:05.000Z", step: "destroy", detail: { owned: ["synthetic"] } },
        { at: "1970-01-01T00:00:07.000Z", step: "destroy", detail: { owned: ["synthetic"] } },
      ]);
    }),
  );
});
