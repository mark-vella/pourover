import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { type AccountCaseTimings, accountCaseTimings } from "@pourover/onboarding/Client/AccountCase";

import { CaseTimings } from "../CaseTimings.ts";

/** Environment binding name that supplies JSON-encoded account case timings to the recording Worker. */
export const ACCOUNT_CASE_TIMINGS = "ACCOUNT_CASE_TIMINGS";

const Seconds = Schema.Int.check(Schema.isGreaterThan(0));

/** Decoded account case review, final-notice, and expiry offsets in seconds. */
export type CaseTimingsSeconds = typeof CaseTimingsSeconds.Type;

/** Schema for the JSON string encoding strictly ordered account case timings in seconds. */
export const CaseTimingsSeconds = Schema.fromJsonString(
  Schema.Struct({ review: Seconds, finalNotice: Seconds, expiry: Seconds }).check(
    Schema.makeFilter(
      (timings) =>
        (timings.review < timings.finalNotice && timings.finalNotice < timings.expiry) ||
        "a case must be reviewed, warned and expired in order",
    ),
  ),
);

const encodeCaseTimings = Schema.encodeEffect(CaseTimingsSeconds);

/** Encodes account case timings as a plain-text Worker binding carrying JSON text directly. */
// Bound as reminderOffsetsBinding binds REMINDER_OFFSETS (./ReminderOffsets.ts): the JSON text itself.
export const caseTimingsBinding = (seconds: CaseTimingsSeconds) =>
  encodeCaseTimings(seconds).pipe(
    Effect.map((text) => ({ type: "plain_text", name: ACCOUNT_CASE_TIMINGS, text }) as const),
    Effect.withSpan("caseTimingsBinding"),
  );

const toTimings = (seconds: CaseTimingsSeconds): AccountCaseTimings => ({
  review: Duration.seconds(seconds.review),
  finalNotice: Duration.seconds(seconds.finalNotice),
  expiry: Duration.seconds(seconds.expiry),
});

/** Layer that reads `CaseTimings` from `ACCOUNT_CASE_TIMINGS` at runtime and falls back to defaults during planning or when unset. */
export const CaseTimingsFromConfig = Layer.effect(
  CaseTimings,
  Effect.gen(function* () {
    const alchemyPhase = yield* Alchemy.ALCHEMY_PHASE;

    if (alchemyPhase === "plan") {
      return accountCaseTimings;
    }

    return yield* Config.option(Config.schema(CaseTimingsSeconds, ACCOUNT_CASE_TIMINGS)).pipe(
      Effect.map(Option.match({ onNone: () => accountCaseTimings, onSome: toTimings })),
    );
  }),
);
