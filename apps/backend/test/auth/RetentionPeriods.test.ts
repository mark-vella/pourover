import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as String from "effect/String";

import { assert, describe, it } from "@effect/vitest";

import { type AuthRetentionPeriods, RetentionPeriods } from "../../src/auth/RetentionPeriods.ts";

const unsetPeriods: AuthRetentionPeriods = { expiredRowGrace: Option.none(), unverifiedSignUp: Option.none() };

const periodsFrom = <E>(layer: Layer.Layer<RetentionPeriods, E>) =>
  layer.pipe(
    Layer.build,
    Effect.map((context) => Context.get(context, RetentionPeriods)),
    Effect.scoped,
  );

const periodsWith = (unverifiedSignUp: Duration.Duration) =>
  periodsFrom(RetentionPeriods.layerOf({ ...unsetPeriods, unverifiedSignUp: Option.some(unverifiedSignUp) }));

const graceOf = (expiredRowGrace: Duration.Duration) =>
  periodsFrom(RetentionPeriods.layerOf({ ...unsetPeriods, expiredRowGrace: Option.some(expiredRowGrace) }));

describe("RetentionPeriods", () => {
  it.effect("refuses an unverified sign-up period that a live verification link could outlast", () =>
    Effect.gen(function* () {
      const halfHour = yield* Duration.minutes(30).pipe(periodsWith, Effect.flip);
      const oneHour = yield* Duration.hours(1).pipe(periodsWith, Effect.flip);

      assert.deepStrictEqual(
        Array.map([halfHour, oneHour], (error) => [
          error._tag,
          String.includes("verification link lives")(error.message),
        ]),
        [
          ["ConfigError", true],
          ["ConfigError", true],
        ],
      );
    }),
  );

  it.effect("refuses a negative or infinite grace and an infinite sign-up period", () =>
    Effect.gen(function* () {
      const negativeGrace = yield* Duration.days(-1).pipe(graceOf, Effect.flip);
      const infiniteGrace = yield* Duration.infinity.pipe(graceOf, Effect.flip);
      const infiniteSignUp = yield* Duration.infinity.pipe(periodsWith, Effect.flip);

      assert.deepStrictEqual(
        Array.map(
          [
            { error: negativeGrace, reason: "must not be negative" },
            { error: infiniteGrace, reason: "must be finite" },
            { error: infiniteSignUp, reason: "must be finite" },
          ],
          ({ error, reason }) => [error._tag, String.includes(reason)(error.message)],
        ),
        [
          ["ConfigError", true],
          ["ConfigError", true],
          ["ConfigError", true],
        ],
      );
    }),
  );

  it.effect("accepts a zero grace and a longer period", () =>
    Effect.gen(function* () {
      const week = yield* periodsWith(Duration.days(7));
      const zeroGrace = yield* graceOf(Duration.zero);

      assert.deepStrictEqual(
        {
          week: Option.map(week.unverifiedSignUp, Duration.toHours),
          zeroGrace: Option.map(zeroGrace.expiredRowGrace, Duration.toMillis),
        },
        { week: Option.some(168), zeroGrace: Option.some(0) },
      );
    }),
  );

  it.effect("ships the owner's periods of 2026-11-10: no grace for expired rows, seven days for a sign-up", () =>
    Effect.gen(function* () {
      const owner = yield* periodsFrom(RetentionPeriods.layer);

      assert.deepStrictEqual(
        {
          expiredRowGrace: Option.map(owner.expiredRowGrace, Duration.toMillis),
          unverifiedSignUp: Option.map(owner.unverifiedSignUp, Duration.toHours),
        },
        { expiredRowGrace: Option.some(0), unverifiedSignUp: Option.some(168) },
      );
    }),
  );
});
