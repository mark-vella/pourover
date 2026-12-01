import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { ReminderStage } from "./RemindClient.command.ts";

export type ReminderOffsetsService = {
  readonly reminders: { readonly [Stage in ReminderStage]: Duration.Duration };
  readonly churnGrace: Duration.Duration;
  /** How long a churned workflow keeps its profile after its churn. None schedules no expiry. */
  readonly expireAfterChurn: Option.Option<Duration.Duration>;
};

const ExpireAfterChurn = Schema.Option(
  Schema.Duration.check(
    Schema.makeFilter(
      (period) =>
        (Duration.isFinite(period) && Duration.isGreaterThan(period, Duration.zero)) ||
        "the churn expiry period must be positive and finite",
    ),
  ),
);

const decodeExpireAfterChurn = Schema.decodeEffect(ExpireAfterChurn);

export class ReminderOffsets extends Context.Service<ReminderOffsets, ReminderOffsetsService>()(
  "@pourover/onboarding/Client/ReminderOffsets",
) {
  static readonly defaults: ReminderOffsetsService = {
    reminders: { "12h": Duration.hours(12), "1w": Duration.days(7), "1m": Duration.days(30) },
    churnGrace: Duration.days(1),
    expireAfterChurn: Option.some(Duration.days(59)),
  };

  static readonly layerOf = (offsets: ReminderOffsetsService) =>
    Layer.effect(
      this,
      decodeExpireAfterChurn(offsets.expireAfterChurn).pipe(
        Effect.as(offsets),
        Effect.mapError((error) => new Config.ConfigError(error)),
      ),
    );

  static readonly layer = this.layerOf(this.defaults);
}
