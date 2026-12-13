import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ReminderOffsets, type ReminderOffsetsService } from "@pourover/onboarding/Client/ReminderOffsets";

/** Environment binding name that supplies JSON-encoded reminder offsets to the recording Worker. */
export const REMINDER_OFFSETS = "REMINDER_OFFSETS";

const Seconds = Schema.Int.check(Schema.isGreaterThan(0));

/** Decoded reminder, churn-grace, and optional expiry offsets in seconds. */
export type ReminderOffsetsSeconds = typeof ReminderOffsetsSeconds.Type;

/** Schema for the JSON string encoding strictly ordered reminder offsets in seconds. */
export const ReminderOffsetsSeconds = Schema.fromJsonString(
  Schema.Struct({
    "12h": Seconds,
    "1w": Seconds,
    "1m": Seconds,
    churnGrace: Seconds,
    expireAfterChurn: Seconds.pipe(Schema.optionalKey),
  }).check(
    Schema.makeFilter(
      (offsets) => (offsets["12h"] < offsets["1w"] && offsets["1w"] < offsets["1m"]) || "reminders must fire in order",
    ),
  ),
);

const encodeReminderOffsets = Schema.encodeEffect(ReminderOffsetsSeconds);

/** Encodes reminder offsets as a plain-text Worker binding carrying JSON text directly. */
// A Worker's Config hands a bound string to the schema as it is, unwrapping only Alchemy's Redacted marker
// (alchemy src/Runtime.ts:57-75), so the binding carries the JSON text itself.
export const reminderOffsetsBinding = (seconds: ReminderOffsetsSeconds) =>
  encodeReminderOffsets(seconds).pipe(
    Effect.map((text) => ({ type: "plain_text", name: REMINDER_OFFSETS, text }) as const),
    Effect.withSpan("reminderOffsetsBinding"),
  );

const toOffsets = (seconds: ReminderOffsetsSeconds): ReminderOffsetsService => ({
  reminders: {
    "12h": Duration.seconds(seconds["12h"]),
    "1w": Duration.seconds(seconds["1w"]),
    "1m": Duration.seconds(seconds["1m"]),
  },
  churnGrace: Duration.seconds(seconds.churnGrace),
  expireAfterChurn: Option.map(Option.fromUndefinedOr(seconds.expireAfterChurn), Duration.seconds),
});

/** Layer that reads `ReminderOffsets` from `REMINDER_OFFSETS` at runtime and returns defaults during planning. */
// At plan, Alchemy binds every Config the init reads from the deploying shell (alchemy src/Platform.ts:573-578).
export const ReminderOffsetsFromConfig = Layer.effect(
  ReminderOffsets,
  Effect.gen(function* () {
    const alchemyPhase = yield* Alchemy.ALCHEMY_PHASE;

    if (alchemyPhase === "plan") {
      return ReminderOffsets.defaults;
    }

    return yield* Config.schema(ReminderOffsetsSeconds, REMINDER_OFFSETS).pipe(Effect.map(toOffsets));
  }),
);
