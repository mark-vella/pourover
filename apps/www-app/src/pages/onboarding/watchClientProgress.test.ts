import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Number from "effect/Number";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import * as String from "effect/String";
import * as TestClock from "effect/testing/TestClock";

import * as InMemory from "@alchemy.run/domain/InMemory";
import { expect, it } from "@effect/vitest";

import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import type { Session } from "@pourover/onboarding/Session.middleware";
import { UserId } from "@pourover/onboarding/UserId";

import { Onboarding } from "../../service/Onboarding.ts";
import * as HostedOnboarding from "../../testing/hostedOnboarding.ts";
import { OnboardingPageMessage as Message } from "./message.ts";
import { Problem } from "./model.ts";
import { watchClientProgress } from "./watchClientProgress.ts";

const alex = UserId.make("u-alex");

const profile = { displayName: "Sam", countryCode: "MT" } as const;

const watchingOnInMemory = Effect.fnUntraced(function* (session: Layer.Layer<Session>) {
  const platform = InMemory.make({ manual: true, now: () => HostedOnboarding.signedInAt + 60_000 });

  const context = yield* Layer.build(HostedOnboarding.clientOnInMemory(session, platform));

  yield* HostedOnboarding.settle(platform.control);

  const watch = (key: UserId) => watchClientProgress(key).pipe(Stream.provideContext(context));

  return {
    client: Context.get(context, ClientOnboardingApi.Client),
    settled: HostedOnboarding.settle(platform.control),
    watch,
  };
});

const liveRequestId = (url: string) =>
  Function.pipe(
    new URL(url).searchParams.get("read") ?? "",
    String.match(/"id":(\d+)/u),
    Option.flatMap((found) => Number.parse(found[1] ?? "")),
    Option.getOrElse(() => -1),
  );

const watchOverSocket = Effect.fnUntraced(function* (socket: Layer.Layer<Socket.WebSocketConstructor>) {
  const context = yield* Layer.build(
    Onboarding.layerAt("https://app.test").pipe(Layer.provide([FetchHttpClient.layer, socket])),
  );

  // The client forks its protocol's `run` unstarted (effect/src/rpc/RpcClient.ts:826-830), and Domain drops a frame
  // that arrives before `run` registers its writer (@alchemy.run/domain/src/Api.ts:1386), so start it before dialling.
  yield* Effect.yieldNow;

  return watchClientProgress(HostedOnboarding.sam).pipe(Stream.provideContext(context));
});

it.effect("reports each progress of the user's own workflow, then the account's deletion", () =>
  Effect.gen(function* () {
    const { client, settled, watch } = yield* watchingOnInMemory(HostedOnboarding.signedInAsSam);
    const received = yield* Queue.unbounded<Message>();

    yield* Effect.forkChild(
      watch(HostedOnboarding.sam).pipe(Stream.runForEach((message) => Queue.offer(received, message))),
    );

    const beforeStart = yield* Queue.take(received);

    yield* client.StartOnboarding({ userId: HostedOnboarding.sam });
    yield* settled;
    const afterStart = yield* Queue.take(received);

    yield* client.SaveProfile({ userId: HostedOnboarding.sam, profile });
    yield* settled;
    const afterProfile = yield* Queue.take(received);

    yield* client.DeleteAccount({ userId: HostedOnboarding.sam });
    yield* settled;
    const afterDeletion = yield* Queue.take(received);

    expect([beforeStart, afterStart, afterProfile, afterDeletion]).toStrictEqual([
      Message.ReceivedProgress({ progress: { state: "not-started", next: ["profile"] } }),
      Message.ReceivedProgress({ progress: { state: "in-progress", next: ["profile"] } }),
      Message.ReceivedProgress({ progress: { state: "in-progress", profile, next: ["profile", "terms"] } }),
      Message.ReceivedDeletion(),
    ]);
  }),
);

it.effect("maps a refused watch to its problem by tag", () =>
  Effect.gen(function* () {
    const asSam = yield* watchingOnInMemory(HostedOnboarding.signedInAsSam);
    const anonymous = yield* watchingOnInMemory(HostedOnboarding.signedOut);

    const foreign = yield* asSam.watch(alex).pipe(Stream.runCollect);
    const withoutSession = yield* anonymous.watch(HostedOnboarding.sam).pipe(Stream.runCollect);

    expect({ foreign, withoutSession }).toStrictEqual({
      foreign: [Message.FailedWatchProgress({ problem: Problem.Forbidden() })],
      withoutSession: [Message.FailedWatchProgress({ problem: Problem.SignedOut() })],
    });
  }),
);

it.effect("keeps a silent watch open past the 20-second call deadline", () =>
  Effect.gen(function* () {
    const dialed = yield* Deferred.make<string>();

    const silentSocket = Layer.succeed(Socket.WebSocketConstructor, (url) => {
      Deferred.doneUnsafe(dialed, Effect.succeed(url));

      return {
        readyState: 1,
        addEventListener: () => {},
        removeEventListener: () => {},
        close: () => {},
        send: () => {},
      };
    });

    const progress = yield* watchOverSocket(silentSocket);
    const watch = yield* progress.pipe(Stream.runHead, Effect.forkChild);

    const url = yield* Deferred.await(dialed);

    yield* TestClock.adjust("10 minutes");

    expect({ url: new URL(url).pathname, exit: watch.pollUnsafe() }).toStrictEqual({
      url: "/api/onboarding/client",
      exit: undefined,
    });
  }),
);

it.effect("logs a frame the page cannot decode, then shows the watch as unavailable", () =>
  Effect.gen(function* () {
    const fromANewerRelease = Layer.succeed(Socket.WebSocketConstructor, (url) => {
      const id = liveRequestId(url);
      const frame = `{"_tag":"Chunk","requestId":${id},"values":[{"state":{"_tag":"FromANewerRelease"},"cursor":1}],"cursor":1}`;

      return {
        readyState: 1,
        addEventListener: (type: string, listener: (event: { data: string }) => void) => {
          if (type === "message") {
            // The frame must arrive after the listener is registered and addEventListener has returned.
            queueMicrotask(() => listener({ data: frame }));
          }
        },
        removeEventListener: () => {},
        close: () => {},
        send: () => {},
      };
    });

    const logs: globalThis.Array<unknown> = [];

    const logger = Logger.make((entry) =>
      logs.push({
        logLevel: entry.logLevel,
        message: entry.message,
        read: entry.fiber.getRef(References.CurrentLogAnnotations)["read"],
        defect: Cause.squash(entry.cause),
      }),
    );

    const progress = yield* watchOverSocket(fromANewerRelease);

    const shown = yield* progress.pipe(
      Stream.runCollect,
      Effect.provideService(References.CurrentLoggers, new Set([logger])),
    );

    expect({ shown, logs }).toStrictEqual({
      shown: [Message.FailedWatchProgress({ problem: Problem.Unavailable() })],
      logs: [
        {
          logLevel: "Error",
          message: ["Domain watch defect"],
          read: "ClientProgress",
          defect: expect.any(Schema.SchemaError),
        },
      ],
    });
  }),
);
