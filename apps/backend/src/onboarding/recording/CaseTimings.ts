import * as Alchemy from "alchemy";
import { packEnvValue } from "alchemy/RuntimeContext";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { type AccountCaseTimings, accountCaseTimings } from "@pourover/onboarding/Client/AccountCase";

import { CaseTimings } from "../CaseTimings.ts";

export const ACCOUNT_CASE_TIMINGS = "ACCOUNT_CASE_TIMINGS";

const Seconds = Schema.Int.check(Schema.isGreaterThan(0));

export const CaseTimingsSeconds = Schema.fromJsonString(
  Schema.Struct({ review: Seconds, finalNotice: Seconds, expiry: Seconds }).check(
    Schema.makeFilter(
      (timings) =>
        (timings.review < timings.finalNotice && timings.finalNotice < timings.expiry) ||
        "a case must be reviewed, warned and expired in order",
    ),
  ),
);

export type CaseTimingsSeconds = typeof CaseTimingsSeconds.Type;

const encodeCaseTimings = Schema.encodeEffect(CaseTimingsSeconds);

// Packed as reminderOffsetsBinding packs REMINDER_OFFSETS (./ReminderOffsets.ts), so init reads back the string.
export const caseTimingsBinding = Effect.fn("caseTimingsBinding")(function* (seconds: CaseTimingsSeconds) {
  const json = yield* encodeCaseTimings(seconds);

  return { type: "plain_text", name: ACCOUNT_CASE_TIMINGS, text: packEnvValue(json) } as const;
});

const toTimings = (seconds: CaseTimingsSeconds): AccountCaseTimings => ({
  review: Duration.seconds(seconds.review),
  finalNotice: Duration.seconds(seconds.finalNotice),
  expiry: Duration.seconds(seconds.expiry),
});

export const CaseTimingsFromConfig = Layer.effect(
  CaseTimings,
  Effect.gen(function* () {
    const alchemyPhase = yield* Alchemy.ALCHEMY_PHASE;

    if (alchemyPhase === "plan") {
      return accountCaseTimings;
    }

    const seconds = yield* Config.option(Config.schema(CaseTimingsSeconds, ACCOUNT_CASE_TIMINGS));

    return Option.match(seconds, { onNone: () => accountCaseTimings, onSome: toTimings });
  }),
);
