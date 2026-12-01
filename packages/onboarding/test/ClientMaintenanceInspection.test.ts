import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { describe, expect, it } from "@effect/vitest";

import { AccountCase, AccountCaseSeq, ErasedThrough, accountCaseTimings } from "../src/Client/AccountCase.ts";
import { AccountWriteOutcome, firstAttempt } from "../src/Client/AccountWriteOutcome.ts";
import { ClientOnboardingState } from "../src/Client/ClientOnboardingState.ts";
import { CaseDiagnostic, diagnose } from "../src/ClientMaintenanceInspection.ts";
import type { Profile } from "../src/Profile.ts";

const { Completed, Deleted, Expired, Finishing } = ClientOnboardingState.cases;

const at = (iso: string) => DateTime.makeUnsafe(iso);

const profile: Profile = { displayName: "Sam", countryCode: "MT" };

const openedCase = AccountCase.make({ openedAt: at("2026-10-27T10:00:05Z"), openedSeq: AccountCaseSeq.make(4) });

const finished = { profile, termsAcceptedAt: at("2026-10-27T09:00:00Z"), submittedAt: at("2026-10-27T10:00:00Z") };

const encode = Schema.encodeEffect(CaseDiagnostic.pipe(Schema.toCodecJson, Schema.fromJsonString));

describe("diagnose", () => {
  it.effect("shows an open case's outcome with its clock, and nothing of its profile", () =>
    Effect.gen(function* () {
      const state = Finishing.make({
        reminders: "active",
        ...finished,
        accountWrite: AccountWriteOutcome.cases.ResolutionRequired.make({
          attempt: firstAttempt,
          reason: "missing-user",
          at: at("2026-10-28T09:00:05Z"),
        }),
        case: openedCase,
      });

      const shown = yield* encode(diagnose(state, accountCaseTimings));

      expect(shown).toBe(
        '{"_tag":"ResolutionRequired","attempt":1,"reason":"missing-user","at":"2026-10-28T09:00:05.000Z","clock":{"openedAt":"2026-10-27T10:00:05.000Z","reviewAt":"2026-11-03T10:00:05.000Z","expiresAt":"2026-11-26T10:00:05.000Z"}}',
      );
    }),
  );

  it.effect("shows a resolved case's clock until it expires, and none after", () =>
    Effect.gen(function* () {
      const completed = { ...finished, completedAt: at("2026-10-28T09:00:00Z") };

      const resolved = yield* encode(diagnose(Completed.make({ ...completed, case: openedCase }), accountCaseTimings));
      const expired = yield* encode(diagnose(Completed.make(completed), accountCaseTimings));

      expect({ resolved, expired }).toStrictEqual({
        resolved:
          '{"_tag":"Completed","clock":{"openedAt":"2026-10-27T10:00:05.000Z","reviewAt":"2026-11-03T10:00:05.000Z","expiresAt":"2026-11-26T10:00:05.000Z"}}',
        expired: '{"_tag":"Completed"}',
      });
    }),
  );

  it.effect("shows a pending write without a case as it was, with no clock", () =>
    Effect.gen(function* () {
      const shown = yield* encode(
        diagnose(
          Finishing.make({
            reminders: "active",
            ...finished,
            accountWrite: AccountWriteOutcome.cases.Pending.make({ attempt: firstAttempt }),
          }),
          accountCaseTimings,
        ),
      );

      expect(shown).toBe('{"_tag":"Pending","attempt":1}');
    }),
  );

  it.effect("shows an expired case as Expired, with when it opened and expired", () =>
    Effect.gen(function* () {
      const state = Expired.make({
        reminders: "active",
        expiredAt: at("2026-11-26T10:00:05Z"),
        caseOpenedAt: at("2026-10-27T10:00:05Z"),
        erasedThrough: ErasedThrough.make(7),
      });

      const shown = yield* encode(diagnose(state, accountCaseTimings));

      expect(shown).toBe(
        '{"_tag":"Expired","expiredAt":"2026-11-26T10:00:05.000Z","caseOpenedAt":"2026-10-27T10:00:05.000Z"}',
      );
    }),
  );

  it.effect("shows a deleted account as Deleted, with when its deletion was requested and nothing else", () =>
    Effect.gen(function* () {
      const state = Deleted.make({ requestedAt: at("2026-11-02T09:00:00Z"), erasedThrough: ErasedThrough.make(7) });

      const shown = yield* encode(diagnose(state, accountCaseTimings));

      expect(shown).toBe('{"_tag":"Deleted","requestedAt":"2026-11-02T09:00:00.000Z"}');
    }),
  );
});
