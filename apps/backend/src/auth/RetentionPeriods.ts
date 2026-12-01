import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { emailVerificationLinkLifetime } from "@pourover/auth/LinkLifetimes";

const FinitePeriod = Schema.Duration.check(
  Schema.makeFilter((period) => Duration.isFinite(period) || "a retention period must be finite"),
);

const ExpiredRowGrace = FinitePeriod.check(
  Schema.makeFilter((period) => !Duration.isNegative(period) || "the expired-row grace must not be negative"),
);

const UnverifiedSignUpPeriod = FinitePeriod.check(
  Schema.makeFilter(
    (period) =>
      Duration.isGreaterThan(period, emailVerificationLinkLifetime) ||
      "an unverified sign-up must be kept longer than its verification link lives",
  ),
);

const AuthRetentionPeriods = Schema.Struct({
  expiredRowGrace: Schema.Option(ExpiredRowGrace),
  unverifiedSignUp: Schema.Option(UnverifiedSignUpPeriod),
});

export type AuthRetentionPeriods = typeof AuthRetentionPeriods.Type;

const decodePeriods = Schema.decodeEffect(AuthRetentionPeriods);

/** The owner's auth retention periods. `None` keeps those rows; the sweep deletes only under a period set here. */
export class RetentionPeriods extends Context.Service<RetentionPeriods, AuthRetentionPeriods>()(
  "@pourover/backend/auth/RetentionPeriods",
) {
  static readonly layerOf = (periods: AuthRetentionPeriods) =>
    Layer.effect(this, decodePeriods(periods).pipe(Effect.mapError((error) => new Config.ConfigError(error))));

  static readonly layer = this.layerOf({
    expiredRowGrace: Option.some(Duration.zero),
    unverifiedSignUp: Option.some(Duration.days(7)),
  });
}
