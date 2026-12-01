import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import { expect, it } from "@effect/vitest";

import { OnboardingForbidden } from "@pourover/onboarding/OnboardingForbidden.rejection";
import { Unauthorized } from "@pourover/onboarding/Session.middleware";

import { awaitAppReady } from "../../local/www-app/awaitAppReady.ts";

const app = "https://app.example";

type Request = HttpClientRequest.HttpClientRequest;

const unavailable = (request: Request) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 503 })));

const signedIn = (request: Request) =>
  Effect.succeed(
    HttpClientResponse.fromWeb(request, Response.json({ userId: "u-ada", role: "client", status: "created" })),
  );

const RequestId = Schema.Union([Schema.String, Schema.Finite]);

const RpcRequest = Schema.fromJsonString(Schema.Struct({ id: RequestId }));

const RpcExit = Schema.TaggedStruct("Exit", {
  requestId: RequestId,
  exit: Schema.Exit(Schema.Void, Schema.Union([Unauthorized, OnboardingForbidden]), Schema.Defect()),
});

const RpcExitLine = RpcExit.pipe(Schema.toCodecJson, Schema.fromJsonString);

type StopRemindersFailure = Unauthorized | ReturnType<typeof OnboardingForbidden.make>;

const textDecoder = new TextDecoder();

const stopRemindersFails = Effect.fnUntraced(function* (request: Request, error: StopRemindersFailure) {
  const body = Predicate.isTagged(request.body, "Uint8Array") ? textDecoder.decode(request.body.body) : "";
  const { id } = yield* Schema.decodeEffect(RpcRequest)(body);
  const line = yield* Schema.encodeEffect(RpcExitLine)(RpcExit.make({ requestId: id, exit: Exit.fail(error) }));

  return HttpClientResponse.fromWeb(request, new Response(`${line}\n`));
}, Effect.orDie);

const signedOut = (request: Request) => stopRemindersFails(request, Unauthorized.make({}));

type Answer = (request: Request, attempt: number) => Effect.Effect<HttpClientResponse.HttpClientResponse>;

const gateway = Effect.fnUntraced(function* (answers: { readonly me: Answer; readonly onboarding: Answer }) {
  const meCalls = yield* Ref.make(0);
  const onboardingCalls = yield* Ref.make(0);

  const answer = (calls: Ref.Ref<number>, respond: Answer, request: Request) =>
    Ref.updateAndGet(calls, (n) => n + 1).pipe(Effect.flatMap((attempt) => respond(request, attempt)));

  const client = HttpClient.make((request, url) =>
    url.pathname === "/api/me"
      ? answer(meCalls, answers.me, request)
      : answer(onboardingCalls, answers.onboarding, request),
  );

  const calls = Effect.all({ me: Ref.get(meCalls), onboarding: Ref.get(onboardingCalls) }, { concurrency: 1 });

  return { client, calls };
});

const startAwaiting = (client: HttpClient.HttpClient) =>
  awaitAppReady(app).pipe(
    Effect.exit,
    Effect.timed,
    Effect.provideService(HttpClient.HttpClient, client),
    Effect.forkChild,
  );

type Outcome = { readonly result: string; readonly afterMillis?: number };

const outcomeOf = (
  fiber: Fiber.Fiber<[Duration.Duration, Exit.Exit<void, Effect.Error<ReturnType<typeof awaitAppReady>>>]>,
): Outcome => {
  const settled = fiber.pollUnsafe();

  if (settled === undefined) {
    return { result: "still waiting" };
  }

  return Exit.match(settled, {
    onFailure: () => ({ result: "died" }),
    onSuccess: ([elapsed, exit]) => ({
      result: Exit.isSuccess(exit)
        ? "ready"
        : Option.match(Exit.findErrorOption(exit), { onNone: () => "died", onSome: (error) => error._tag }),
      afterMillis: Duration.toMillis(elapsed),
    }),
  });
};

it.effect("a probe that never answers fails with TimeoutError at 60 seconds and interrupts its request", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const released = yield* Deferred.make<void>();

    const holding = HttpClient.make(() =>
      Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => Deferred.succeed(released, undefined)),
      ),
    );

    const waiting = yield* startAwaiting(holding);

    yield* Deferred.await(entered);
    yield* TestClock.adjust("59 seconds");
    const beforeDeadline = outcomeOf(waiting);

    yield* TestClock.adjust("2 seconds");
    const afterDeadline = outcomeOf(waiting);
    const requestInterrupted = yield* Deferred.isDone(released);

    expect({ beforeDeadline, afterDeadline, requestInterrupted }).toStrictEqual({
      beforeDeadline: { result: "still waiting" },
      afterDeadline: { result: "TimeoutError", afterMillis: 60_000 },
      requestInterrupted: true,
    });
  }).pipe(Effect.scoped),
);

it.effect("unavailable hops are retried until the whole chain answers, before the deadline", () =>
  Effect.gen(function* () {
    const { client, calls } = yield* gateway({
      me: (request, attempt) => (attempt <= 2 ? unavailable(request) : signedIn(request)),
      onboarding: (request, attempt) => (attempt <= 2 ? unavailable(request) : signedOut(request)),
    });

    const waiting = yield* startAwaiting(client);

    yield* TestClock.adjust("61 seconds");
    const { result, afterMillis = Infinity } = outcomeOf(waiting);
    const answered = yield* calls;

    expect({ result, beforeDeadline: afterMillis < 60_000, answered }).toStrictEqual({
      result: "ready",
      beforeDeadline: true,
      answered: { me: 5, onboarding: 3 },
    });
  }).pipe(Effect.scoped),
);

it.effect("a failure other than unavailability fails at once without a retry", () =>
  Effect.gen(function* () {
    const { client, calls } = yield* gateway({
      me: signedIn,
      onboarding: (request) => stopRemindersFails(request, OnboardingForbidden.make({})),
    });

    const waiting = yield* startAwaiting(client);

    yield* TestClock.adjust("61 seconds");
    const outcome = outcomeOf(waiting);
    const answered = yield* calls;

    expect({ outcome, answered }).toStrictEqual({
      outcome: { result: "OnboardingForbidden", afterMillis: 0 },
      answered: { me: 1, onboarding: 1 },
    });
  }).pipe(Effect.scoped),
);
