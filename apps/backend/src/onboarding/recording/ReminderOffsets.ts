import * as Alchemy from "alchemy";
import { packEnvValue } from "alchemy/RuntimeContext";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ReminderOffsets, type ReminderOffsetsService } from "@pourover/onboarding/Client/ReminderOffsets";

export const REMINDER_OFFSETS = "REMINDER_OFFSETS";

const Seconds = Schema.Int.check(Schema.isGreaterThan(0));

export const ReminderOffsetsSeconds = Schema.fromJsonString(
  Schema.Struct({
    "12h": Seconds,
    "1w": Seconds,
    "1m": Seconds,
    churnGrace: Seconds,
    expireAfterChurn: Schema.optionalKey(Seconds),
  }).check(
    Schema.makeFilter(
      (offsets) => (offsets["12h"] < offsets["1w"] && offsets["1w"] < offsets["1m"]) || "reminders must fire in order",
    ),
  ),
);

export type ReminderOffsetsSeconds = typeof ReminderOffsetsSeconds.Type;

const encodeReminderOffsets = Schema.encodeEffect(ReminderOffsetsSeconds);

// Init reads Config through Alchemy's interceptor, whose RuntimeContext.get JSON-parses a value that is a JSON
// document (alchemy src/RuntimeContext.ts:191-207) and hands the schema a re-serialised string
// (src/Platform.ts:579-594). packEnvValue quotes it, so the read gives back the string as bound.
export const reminderOffsetsBinding = Effect.fn("reminderOffsetsBinding")(function* (seconds: ReminderOffsetsSeconds) {
  const json = yield* encodeReminderOffsets(seconds);

  return { type: "plain_text", name: REMINDER_OFFSETS, text: packEnvValue(json) } as const;
});

const toOffsets = (seconds: ReminderOffsetsSeconds): ReminderOffsetsService => ({
  reminders: {
    "12h": Duration.seconds(seconds["12h"]),
    "1w": Duration.seconds(seconds["1w"]),
    "1m": Duration.seconds(seconds["1m"]),
  },
  churnGrace: Duration.seconds(seconds.churnGrace),
  expireAfterChurn: Option.map(Option.fromUndefinedOr(seconds.expireAfterChurn), Duration.seconds),
});

// At plan, Alchemy binds every Config the init reads from the deploying shell (alchemy src/Platform.ts:573-578).
export const ReminderOffsetsFromConfig = Layer.effect(
  ReminderOffsets,
  Effect.gen(function* () {
    const alchemyPhase = yield* Alchemy.ALCHEMY_PHASE;

    if (alchemyPhase === "plan") {
      return ReminderOffsets.defaults;
    }

    const seconds = yield* Config.schema(ReminderOffsetsSeconds, REMINDER_OFFSETS);

    return toOffsets(seconds);
  }),
);
