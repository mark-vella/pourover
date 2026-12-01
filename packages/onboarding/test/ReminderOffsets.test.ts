import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as String from "effect/String";

import { assert, describe, it } from "@effect/vitest";

import { ReminderOffsets } from "../src/Client/ReminderOffsets.ts";

const offsetsFrom = <E>(layer: Layer.Layer<ReminderOffsets, E>) =>
  layer.pipe(
    Layer.build,
    Effect.map((context) => Context.get(context, ReminderOffsets)),
    Effect.scoped,
  );

const expiringAfter = (expireAfterChurn: Duration.Duration) =>
  offsetsFrom(
    ReminderOffsets.layerOf({ ...ReminderOffsets.defaults, expireAfterChurn: Option.some(expireAfterChurn) }),
  );

describe("ReminderOffsets", () => {
  it.effect("refuses a churn expiry period that is zero, negative or infinite", () =>
    Effect.gen(function* () {
      const refusals = yield* Effect.forEach(
        [Duration.zero, Duration.days(-40), Duration.infinity],
        (period) => period.pipe(expiringAfter, Effect.flip),
        { concurrency: 1 },
      );

      assert.deepStrictEqual(
        Array.map(refusals, (error) => [error._tag, String.includes("must be positive and finite")(error.message)]),
        [
          ["ConfigError", true],
          ["ConfigError", true],
          ["ConfigError", true],
        ],
      );
    }),
  );

  it.effect("accepts a positive period, and holds the owner's 59 days after churn by default", () =>
    Effect.gen(function* () {
      const sixtyDays = yield* expiringAfter(Duration.days(60));
      const owners = yield* offsetsFrom(ReminderOffsets.layer);

      assert.deepStrictEqual(
        {
          sixtyDays: Option.map(sixtyDays.expireAfterChurn, Duration.toDays),
          owners: Option.map(owners.expireAfterChurn, Duration.toDays),
        },
        { sixtyDays: Option.some(60), owners: Option.some(59) },
      );
    }),
  );
});
