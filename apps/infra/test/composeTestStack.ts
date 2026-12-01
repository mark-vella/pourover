import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { RecordingAuthWorker } from "@pourover/backend/auth/recording/worker";
import {
  ACCOUNT_CASE_TIMINGS,
  type CaseTimingsSeconds,
  caseTimingsBinding,
} from "@pourover/backend/onboarding/recording/CaseTimings";
import {
  REMINDER_OFFSETS,
  type ReminderOffsetsSeconds,
  reminderOffsetsBinding,
} from "@pourover/backend/onboarding/recording/ReminderOffsets";
import { RecordingOnboardingWorker } from "@pourover/backend/onboarding/recording/worker";

import type { TestStackAuthRateLimit } from "../src/AuthRateLimit.ts";
import { composeAuth } from "../src/composeAuth.ts";
import type { DatabaseHandles } from "../src/Database.ts";

/**
 * The deployed suites whose stack is `composeTestStack` plus an Action, which creates no cloud object
 * (`auth.test.ts`, `onboarding.test.ts`), and the stage each runs on.
 */
export const authTest = { name: "PvAuthTest", stage: "dev" } as const;

export const onboardingTest = { name: "PvOnboardTest", stage: "dev" } as const;

export const reminderOffsets = {
  "12h": 15,
  "1w": 45,
  "1m": 60,
  churnGrace: 15,
  expireAfterChurn: 60,
} satisfies ReminderOffsetsSeconds;

const caseTimings = { review: 20, finalNotice: 40, expiry: 60 } satisfies CaseTimingsSeconds;

// The deployed scenarios sign users in from one machine faster than a person does, so they raise the limits, not lift
// them. One machine is one client and one /48, so both budgets are the same.
const testStackAuthRateLimit = {
  client: { limit: 600, period: 60 },
  network: { limit: 600, period: 60 },
} satisfies TestStackAuthRateLimit;

export const composeTestStack = Effect.fn("composeTestStack")(function* (handles?: DatabaseHandles) {
  const composed = yield* composeAuth(RecordingAuthWorker, RecordingOnboardingWorker, handles, {
    accountResolution: "retry",
    clientMaintenance: Option.none(),
    testStackAuthRateLimit,
  });

  const offsets = yield* reminderOffsetsBinding(reminderOffsets).pipe(Effect.orDie);
  const timings = yield* caseTimingsBinding(caseTimings).pipe(Effect.orDie);

  yield* composed.onboarding.bind`${REMINDER_OFFSETS}`({ bindings: [offsets] });
  yield* composed.onboarding.bind`${ACCOUNT_CASE_TIMINGS}`({ bindings: [timings] });

  return composed;
});
