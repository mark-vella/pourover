import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as Domain from "@alchemy.run/domain";
import * as Story from "@effect/ui/testing/Story";
import { describe, expect, it } from "@effect/vitest";

import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { OnboardingForbidden } from "@pourover/onboarding/OnboardingForbidden.rejection";
import type { Progress } from "@pourover/onboarding/Progress";
import { AuthenticationUnavailable, Unauthorized } from "@pourover/onboarding/Session.middleware";
import { StepNotAllowed } from "@pourover/onboarding/StepNotAllowed.rejection";
import { UserId } from "@pourover/onboarding/UserId";

import { LoggedInRoute, stopRemindersSearch } from "../../routes.ts";
import {
  Onboarding,
  type OnboardingService,
  OnboardingUnavailable,
  type StepFailure,
} from "../../service/Onboarding.ts";
import { SendStep, StartOnboarding, StopReminders, startOnboarding } from "./command.ts";
import { OnboardingPageMessage as Message } from "./message.ts";
import { Intent, Problem } from "./model.ts";
import { OnboardingPageNoDeps } from "./OnboardingPage.ts";

const userId = UserId.make("u-sam");

const profile = { displayName: "Sam", countryCode: "MT" } as const;

const termsAcceptedAt = DateTime.makeUnsafe("2026-10-28T09:00:00Z");

const submittedAt = DateTime.makeUnsafe("2026-10-28T10:00:00Z");

const ready: Progress = { state: "in-progress", profile, termsAcceptedAt, next: ["profile", "submit"] };

const finishing: Progress = { state: "finishing", profile, termsAcceptedAt, submittedAt, next: ["submit"] };

const unused = Effect.die("not used by this test");

const onboardingLayer = (overrides: Partial<OnboardingService>) =>
  Layer.mergeAll(StartOnboarding.layer, SendStep.layer, StopReminders.layer).pipe(
    Layer.provide(
      Layer.succeed(Onboarding, {
        start: () => unused,
        saveProfile: () => unused,
        acceptTerms: () => unused,
        submit: () => unused,
        stopReminders: () => unused,
        deleteAccount: () => unused,
        ...overrides,
      }),
    ),
  );

const withContext =
  <ROut>(provided: Layer.Layer<ROut>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(Layer.build(provided), (context) => Effect.provideContext(effect, context));

const resendId = ClientCommandId.make("u-sam:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");

const ownFreshId = /^u-sam:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type Sent = { readonly step: string; readonly target: UserId; readonly commandId: string };

const recordingSteps = (sent: globalThis.Array<Sent>) =>
  onboardingLayer({
    saveProfile: ({ userId: target, commandId }) =>
      Effect.sync(() => sent.push({ step: "profile", target, commandId })).pipe(Effect.as(ready)),
    acceptTerms: ({ userId: target, commandId }) =>
      Effect.sync(() => sent.push({ step: "terms", target, commandId })).pipe(Effect.as(ready)),
    submit: ({ userId: target, commandId }) =>
      Effect.sync(() => sent.push({ step: "submit", target, commandId })).pipe(Effect.as(finishing)),
  });

const submitFailingWith = (error: StepFailure) =>
  SendStep.make({ userId, intent: Intent.Submit(), resend: Option.some(resendId) }).effect.pipe(
    withContext(onboardingLayer({ submit: () => Effect.fail(error) })),
  );

describe("onboarding commands", () => {
  it.effect("a new step is sent for the user's own workflow under a fresh id of the user's own", () =>
    Effect.gen(function* () {
      const sent: globalThis.Array<Sent> = [];

      const results = yield* Effect.forEach(
        [Intent.SaveProfile({ profile }), Intent.AcceptTerms(), Intent.Submit()],
        (intent) => SendStep.make({ userId, intent, resend: Option.none() }).effect,
        { concurrency: 1 },
      ).pipe(withContext(recordingSteps(sent)));

      const [profileId, termsId, submitId] = Array.map(sent, ({ commandId }) => commandId);

      expect({
        results,
        steps: Array.map(sent, ({ step, target }) => ({ step, target })),
        ownFresh: Array.map(sent, ({ commandId }) => ownFreshId.test(commandId)),
        distinct: profileId !== termsId && termsId !== submitId && profileId !== submitId,
      }).toStrictEqual({
        results: [Message.SucceededStep(), Message.SucceededStep(), Message.SucceededStep()],
        steps: [
          { step: "profile", target: userId },
          { step: "terms", target: userId },
          { step: "submit", target: userId },
        ],
        ownFresh: [true, true, true],
        distinct: true,
      });
    }),
  );

  it.effect("a resent step goes out under the id it was first sent with", () =>
    Effect.gen(function* () {
      const sent: globalThis.Array<Sent> = [];

      const result = yield* SendStep.make({
        userId,
        intent: Intent.AcceptTerms(),
        resend: Option.some(resendId),
      }).effect.pipe(withContext(recordingSteps(sent)));

      expect({ result, sent }).toStrictEqual({
        result: Message.SucceededStep(),
        sent: [{ step: "terms", target: userId, commandId: "u-sam:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d" }],
      });
    }),
  );

  it.effect("a failed step reports its intent, its problem by tag and the id it was sent under", () =>
    Effect.gen(function* () {
      const refused = yield* submitFailingWith(StepNotAllowed.make({ step: "submit", progress: ready }));
      const forbidden = yield* submitFailingWith(OnboardingForbidden.make({}));
      const signedOut = yield* submitFailingWith(Unauthorized.make({}));
      const authDown = yield* submitFailingWith(AuthenticationUnavailable.make({}));
      const transportDown = yield* submitFailingWith(OnboardingUnavailable.make({}));

      const failed = (problem: Problem) =>
        Message.FailedStep({ intent: Intent.Submit(), problem, commandId: resendId });

      expect([refused, forbidden, signedOut, authDown, transportDown]).toStrictEqual([
        failed(Problem.StepNotAllowed({ step: "submit" })),
        failed(Problem.Forbidden()),
        failed(Problem.SignedOut()),
        failed(Problem.Unavailable()),
        failed(Problem.Unavailable()),
      ]);
    }),
  );

  it.effect("a step the server refuses as a reused command id dies, so the page keeps no id to resend it under", () =>
    Effect.gen(function* () {
      const reused = Domain.CommandIdReused.make({ commandId: resendId });

      const exit = yield* SendStep.make({ userId, intent: Intent.Submit(), resend: Option.some(resendId) }).effect.pipe(
        withContext(onboardingLayer({ submit: () => Effect.die(reused) })),
        Effect.exit,
      );

      expect(exit).toStrictEqual(Exit.die(reused));
    }),
  );

  it.effect("entering from the stop link calls stopReminders once for the user, and reports the reply", () =>
    Effect.gen(function* () {
      const stops: globalThis.Array<UserId> = [];

      const s = yield* Story.make(OnboardingPageNoDeps, {
        initialRoute: LoggedInRoute.Onboarding({ search: stopRemindersSearch(true) }),
        userId,
      });

      s.expectExact(startOnboarding(userId), StopReminders.make({ userId }))
        .resolve(StartOnboarding, undefined)
        .resolve(StopReminders, Message.SucceededStopReminders({ progress: ready }));

      const results = yield* Effect.all(
        [StartOnboarding.make({ userId }).effect.pipe(Effect.exit), StopReminders.make({ userId }).effect],
        { concurrency: 1 },
      ).pipe(
        withContext(
          onboardingLayer({
            start: () => Effect.succeed(ready),
            stopReminders: ({ userId: target }) => Effect.sync(() => stops.push(target)).pipe(Effect.as(ready)),
          }),
        ),
      );

      expect({ stops, results }).toStrictEqual({
        stops: [userId],
        results: [Exit.void, Message.SucceededStopReminders({ progress: ready })],
      });
    }),
  );

  it.effect("a refused or unreachable stop maps to its problem by tag", () =>
    Effect.gen(function* () {
      const failures = [
        OnboardingForbidden.make({}),
        Unauthorized.make({}),
        AuthenticationUnavailable.make({}),
        OnboardingUnavailable.make({}),
      ] as const;

      const results = yield* Effect.forEach(
        failures,
        (error) =>
          StopReminders.make({ userId }).effect.pipe(
            withContext(onboardingLayer({ stopReminders: () => Effect.fail(error) })),
          ),
        { concurrency: 1 },
      );

      expect(results).toStrictEqual([
        Message.FailedStopReminders({ problem: Problem.Forbidden() }),
        Message.FailedStopReminders({ problem: Problem.SignedOut() }),
        Message.FailedStopReminders({ problem: Problem.Unavailable() }),
        Message.FailedStopReminders({ problem: Problem.Unavailable() }),
      ]);
    }),
  );
});
