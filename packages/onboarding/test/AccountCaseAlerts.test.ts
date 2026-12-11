import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Ref from "effect/Ref";

import * as InMemory from "@alchemy.run/domain/InMemory";
import { describe, expect, it } from "@effect/vitest";

import { AccountStatus } from "../src/AccountStatus.external.ts";
import { AcceptTerms } from "../src/Client/AcceptTerms.command.ts";
import { AccountCaseSeq, accountCaseTimings } from "../src/Client/AccountCase.ts";
import { AccountCaseAlert, type AccountCaseAlertStage } from "../src/Client/AccountCaseAlert.external.ts";
import { AccountResolutionAuthority } from "../src/Client/AccountResolutionAuthority.context.ts";
import * as AccountWriteOutcome from "../src/Client/AccountWriteOutcome.ts";
import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { CompleteOnboarding } from "../src/Client/CompleteOnboarding.command.ts";
import { ExpireAccountCase } from "../src/Client/ExpireAccountCase.command.ts";
import { ReminderMail } from "../src/Client/ReminderMail.external.ts";
import { ReminderOffsets } from "../src/Client/ReminderOffsets.ts";
import { RequireAccountResolution } from "../src/Client/RequireAccountResolution.command.ts";
import { RetryAccountResolution } from "../src/Client/RetryAccountResolution.command.ts";
import { ReviewAccountCase } from "../src/Client/ReviewAccountCase.command.ts";
import { SaveProfile } from "../src/Client/SaveProfile.command.ts";
import { Submit } from "../src/Client/Submit.command.ts";
import { CurrentActor } from "../src/CurrentActor.context.ts";
import { Onboarding, onboardingHandlers } from "../src/Onboarding.model.ts";
import { UserId } from "../src/UserId.ts";
import { erasesEveryCase } from "./erasesEveryCase.ts";
import { settle } from "./settle.ts";

const asSam = Effect.provideService(CurrentActor, { userId: "u-sam", role: "client", status: "created" });

const recording = Effect.provideService(AccountResolutionAuthority, "record");

const opened = AccountCaseSeq.make(4);

const alert = (stage: AccountCaseAlertStage) => ({
  userId: UserId.make("u-sam"),
  stage,
  expiresAt: DateTime.makeUnsafe("2026-11-26T10:00:05Z"),
});

type Raised = ReturnType<typeof alert>;

type Later = "retried" | "completed" | "expired";

const reviewAlertedAfter = Effect.fnUntraced(function* (later: ReadonlyArray<Later>) {
  const raised = yield* Ref.make<ReadonlyArray<Raised>>([]);
  const platform = InMemory.make({ manual: true, now: () => Date.parse("2026-10-27T10:00:05Z") });

  const hosted = yield* Layer.build(
    Onboarding.layer(
      onboardingHandlers("record", accountCaseTimings).pipe(
        Layer.provide(
          Layer.mergeAll(
            ReminderOffsets.layer,
            ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void })),
            AccountStatus.toLayer(
              Effect.succeed({
                markOnboarded: () => Effect.void,
                deleteAuthUser: () => Effect.die("no account is deleted"),
              }),
            ),
            erasesEveryCase,
            AccountCaseAlert.toLayer(
              Effect.succeed({ raise: (args) => Ref.update(raised, (earlier) => [...earlier, args]) }),
            ),
          ),
        ),
      ),
    ).pipe(Layer.provide(platform.layer)),
  );

  const onboardings = Context.get(hosted, ClientOnboarding);
  const target = UserId.make("u-sam");
  const retried = AccountWriteOutcome.AccountWriteAttempt.make(2);

  yield* onboardings
    .send(SaveProfile.make({ userId: target, profile: { displayName: "Sam", countryCode: "MT" } }))
    .pipe(asSam);
  yield* onboardings.send(AcceptTerms.make({ userId: target })).pipe(asSam);
  yield* onboardings.send(Submit.make({ userId: target })).pipe(asSam);
  yield* onboardings
    .send(
      RequireAccountResolution.make({
        userId: target,
        attempt: AccountWriteOutcome.firstAttempt,
        reason: "missing-user",
      }),
    )
    .pipe(recording);
  yield* onboardings.send(ReviewAccountCase.make({ userId: target, stage: "review", openedSeq: opened }));
  yield* Effect.forEach(
    later,
    (step) =>
      Match.value(step).pipe(
        Match.when("retried", () =>
          onboardings
            .send(
              RetryAccountResolution.make({
                userId: target,
                attempt: AccountWriteOutcome.firstAttempt,
                requestId: AccountWriteOutcome.AccountResolutionRequestId.make("retry-1"),
              }),
            )
            .pipe(recording),
        ),
        Match.when("completed", () => onboardings.send(CompleteOnboarding.make({ userId: target, attempt: retried }))),
        Match.when("expired", () => onboardings.send(ExpireAccountCase.make({ userId: target, openedSeq: opened }))),
        Match.exhaustive,
      ),
    { concurrency: 1, discard: true },
  );

  const failures = yield* settle(platform.control);
  const alerts = yield* Ref.get(raised);

  return { raised: alerts, failures };
}, Effect.scoped);

describe("AccountCaseAlerts, delivered after later commits", () => {
  it.effect("raises the review alert of a case that is still open when it runs", () =>
    Effect.gen(function* () {
      const delivered = yield* reviewAlertedAfter([]);

      expect(delivered).toStrictEqual({ raised: [alert("review")], failures: [] });
    }),
  );

  it.effect("raises the review alert of a case a retry kept open", () =>
    Effect.gen(function* () {
      const delivered = yield* reviewAlertedAfter(["retried"]);

      expect(delivered).toStrictEqual({ raised: [alert("review")], failures: [] });
    }),
  );

  it.effect("raises nothing for a review alert that runs after the case resolved", () =>
    Effect.gen(function* () {
      const delivered = yield* reviewAlertedAfter(["retried", "completed"]);

      expect(delivered).toStrictEqual({ raised: [], failures: [] });
    }),
  );

  it.effect("raises only the expiry for a review alert that runs after the case expired", () =>
    Effect.gen(function* () {
      const delivered = yield* reviewAlertedAfter(["expired"]);

      expect(delivered).toStrictEqual({ raised: [alert("expired")], failures: [] });
    }),
  );
});
