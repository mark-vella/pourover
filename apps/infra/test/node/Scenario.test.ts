import * as Array from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Cookies from "effect/http/Cookies";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { expect, it } from "@effect/vitest";

import type { Progress } from "@pourover/onboarding/Progress";
import { UserId } from "@pourover/onboarding/UserId";

import * as Scenario from "../Scenario.ts";

const appOrigin = "https://app.example";

type Sent = {
  readonly method: string;
  readonly url: string;
  readonly cookie: string | null;
  readonly origin: string | null;
};

const signedInBrowser = Effect.gen(function* () {
  const sent = yield* Ref.make<ReadonlyArray<Sent>>([]);

  const recording = HttpClient.make((request, url) =>
    Ref.update(
      sent,
      Array.append({
        method: request.method,
        url: url.href,
        cookie: request.headers["cookie"] ?? null,
        origin: request.headers["origin"] ?? null,
      }),
    ).pipe(Effect.as(HttpClientResponse.fromWeb(request, new Response(null, { status: 503 })))),
  );

  const currentStep = yield* Ref.make("start the scenario");

  const browser = yield* Scenario.openBrowser({ origin: appOrigin, currentStep }).pipe(
    Effect.provideService(HttpClient.HttpClient, recording),
  );

  const now = yield* Clock.currentTimeMillis;
  const signedIn = Cookies.fromSetCookie([`${Scenario.sessionCookie}=signed-session; Path=/; Secure; HttpOnly`]);

  yield* browser.replaceCookies(Cookies.mergeIntoArray([], appOrigin, signedIn, now));

  return { browser, sent: Ref.get(sent), anonymous: recording };
});

const commandSent: ReadonlyArray<Sent> = [
  {
    method: "POST",
    url: `${appOrigin}/api/onboarding/client/`,
    cookie: `${Scenario.sessionCookie}=signed-session`,
    origin: appOrigin,
  },
];

it.effect("the app's Onboarding service sends its commands with the browser's session cookie and Origin", () =>
  Effect.gen(function* () {
    const { browser, sent, anonymous } = yield* signedInBrowser;

    const onboarding = yield* Scenario.openAppOnboarding(browser).pipe(
      Effect.provideService(HttpClient.HttpClient, anonymous),
    );

    yield* Effect.exit(onboarding.start({ userId: UserId.make("u-ada") }));

    const requests = yield* sent;

    expect(requests).toStrictEqual(commandSent);
  }).pipe(Effect.scoped),
);

it.effect("the onboarding Api client sends its commands with the browser's session cookie and Origin", () =>
  Effect.gen(function* () {
    const { browser, sent, anonymous } = yield* signedInBrowser;

    const client = yield* Scenario.openOnboarding(browser).pipe(
      Effect.provideService(HttpClient.HttpClient, anonymous),
    );

    yield* Effect.exit(client.StartOnboarding({ userId: UserId.make("u-ada") }));

    const requests = yield* sent;

    expect(requests).toStrictEqual(commandSent);
  }).pipe(Effect.scoped),
);

const notStarted: Progress = { state: "not-started", next: ["profile"] };

const started: Progress = { state: "in-progress", next: ["profile"] };

const saved: Progress = { state: "in-progress", next: ["profile", "terms"] };

const accepted: Progress = { state: "in-progress", next: ["profile", "submit"] };

const finishing: Progress = { state: "finishing", next: ["submit"] };

const completed: Progress = { state: "completed", next: [] };

const transitions = [
  ["not-started", ["profile"]],
  ["in-progress", ["profile"]],
  ["in-progress", ["profile", "terms"]],
  ["in-progress", ["profile", "submit"]],
  ["finishing", ["submit"]],
  ["completed", []],
];

it.effect("a watch that repeats a state between steps waits for completed and keeps one of each transition", () =>
  Effect.gen(function* () {
    const currentStep = yield* Ref.make("start the scenario");
    const frames = yield* Queue.unbounded<Progress>();
    const watched = yield* Scenario.watchProgress({ currentStep }, Stream.fromQueue(frames));

    yield* Queue.offerAll(frames, [notStarted, started, started, saved, saved, accepted, finishing, finishing]);

    const waiting = yield* watched
      .reached("watch the account write complete the workflow", ["completed", []], "60 seconds")
      .pipe(Effect.forkChild);

    yield* TestClock.adjust("10 seconds");
    const pendingBeforeCompleted = yield* Effect.sync(() => waiting.pollUnsafe() === undefined);

    yield* Queue.offer(frames, completed);
    yield* TestClock.adjust("1 second");

    const seen = yield* Fiber.join(waiting);
    const raw = yield* watched.raw;

    expect({ pendingBeforeCompleted, seen, frames: raw.length }).toStrictEqual({
      pendingBeforeCompleted: true,
      seen: transitions,
      frames: 9,
    });
  }).pipe(Effect.scoped),
);

it.effect("a watch that never reaches completed fails the step that awaits it", () =>
  Effect.gen(function* () {
    const currentStep = yield* Ref.make("start the scenario");

    const watched = yield* Scenario.watchProgress(
      { currentStep },
      Stream.fromIterable([notStarted, started, started, saved, accepted, accepted, finishing, finishing]),
    );

    const waiting = yield* watched
      .reached("watch the account write complete the workflow", ["completed", []], "60 seconds")
      .pipe(Effect.flip, Effect.forkChild);

    yield* TestClock.adjust("61 seconds");

    const failed = yield* Fiber.join(waiting);

    expect({ stepFailed: Predicate.isTagged(failed, "ScenarioStepFailed"), step: failed.step }).toStrictEqual({
      stepFailed: true,
      step: "watch the account write complete the workflow",
    });
  }).pipe(Effect.scoped),
);

it.effect("a watch that skips a transition fails the step that awaits it", () =>
  Effect.gen(function* () {
    const currentStep = yield* Ref.make("start the scenario");

    const watched = yield* Scenario.watchProgress(
      { currentStep },
      Stream.fromIterable([notStarted, started, started, accepted, finishing, completed]),
    );

    const waiting = yield* watched
      .reached("watch the saved profile", ["in-progress", ["profile", "terms"]], "30 seconds")
      .pipe(Effect.flip, Effect.forkChild);

    yield* TestClock.adjust("31 seconds");

    const failed = yield* Fiber.join(waiting);

    expect({ stepFailed: Predicate.isTagged(failed, "ScenarioStepFailed"), step: failed.step }).toStrictEqual({
      stepFailed: true,
      step: "watch the saved profile",
    });
  }).pipe(Effect.scoped),
);
