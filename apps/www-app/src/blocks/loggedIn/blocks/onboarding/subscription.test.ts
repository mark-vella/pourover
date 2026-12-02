import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Queue from "effect/Queue";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as InMemory from "@alchemy.run/domain/InMemory";
import { describe, expect, it } from "@effect/vitest";

import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import type { Session } from "@pourover/onboarding/Session.middleware";
import { UserId } from "@pourover/onboarding/UserId";

import { Onboarding } from "../../../../service/Onboarding.ts";
import {
  clientOnInMemory,
  sam,
  settle,
  signedInAsSam,
  signedInAt,
  signedOut,
} from "../../../../testing/hostedOnboarding.ts";
import { Message } from "./message.ts";
import { Problem } from "./model.ts";
import { subscriptions } from "./subscription.ts";

const alex = UserId.make("u-alex");

const profile = { displayName: "Sam", countryCode: "MT" } as const;

const watchingOnInMemory = Effect.fnUntraced(function* (session: Layer.Layer<Session>) {
  const platform = InMemory.make({ manual: true, now: () => signedInAt + 60_000 });

  const context = yield* Layer.build(
    subscriptions.progress.layer.pipe(Layer.provideMerge(clientOnInMemory(session, platform))),
  );

  yield* settle(platform.control);

  const watch = (key: UserId) =>
    subscriptions.progress.dependenciesToStream({ key }).pipe(Stream.provideContext(context));

  return { client: Context.get(context, ClientOnboardingApi.Client), settled: settle(platform.control), watch };
});

// oxlint-disable-next-line effecttsgo/schema-sync -- read inside the fake Socket.WebSocketConstructor, which must return a socket synchronously
const decodeLiveRequest = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ id: Schema.Int })));

const watchOverSocket = Effect.fnUntraced(function* (socket: Layer.Layer<Socket.WebSocketConstructor>) {
  const context = yield* Layer.build(
    subscriptions.progress.layer.pipe(
      Layer.provide(Onboarding.layerAt("https://app.test")),
      Layer.provide([FetchHttpClient.layer, socket]),
    ),
  );

  // The client forks its protocol's `run` unstarted (effect/src/rpc/RpcClient.ts:819-823), and Domain drops a frame
  // that arrives before `run` registers its writer (@alchemy.run/domain/src/Api.ts:1386), so start it before dialling.
  yield* Effect.yieldNow;

  return subscriptions.progress.dependenciesToStream({ key: sam }).pipe(Stream.provideContext(context));
});

describe("onboarding progress watch", () => {
  it.effect("reports each progress of the user's own workflow, then the account's deletion", () =>
    Effect.gen(function* () {
      const { client, settled, watch } = yield* watchingOnInMemory(signedInAsSam);
      const received = yield* Queue.unbounded<typeof Message.Type>();

      yield* Effect.forkChild(watch(sam).pipe(Stream.runForEach((message) => Queue.offer(received, message))));

      const beforeStart = yield* Queue.take(received);

      yield* client.StartOnboarding(sam);
      yield* settled;
      const afterStart = yield* Queue.take(received);

      yield* client.SaveProfile(sam, { profile });
      yield* settled;
      const afterProfile = yield* Queue.take(received);

      yield* client.DeleteAccount(sam, {});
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
      const asSam = yield* watchingOnInMemory(signedInAsSam);
      const anonymous = yield* watchingOnInMemory(signedOut);

      const foreign = yield* asSam.watch(alex).pipe(Stream.runCollect);
      const withoutSession = yield* anonymous.watch(sam).pipe(Stream.runCollect);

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
        const { id } = decodeLiveRequest(new URL(url).searchParams.get("read") ?? "");
        const frame = `{"_tag":"Chunk","requestId":${id},"values":[{"state":{"_tag":"FromANewerRelease"},"cursor":1}],"cursor":1}`;

        return {
          readyState: 1,
          addEventListener: (type: string, listener: (event: { data: string }) => void) => {
            if (type === "message") {
              // oxlint-disable-next-line effecttsgo/global-timers -- the fake WebSocket's addEventListener is a synchronous DOM callback, and the frame must arrive after the listener returns
              setTimeout(() => listener({ data: frame }), 0);
            }
          },
          removeEventListener: () => {},
          close: () => {},
          send: () => {},
        };
      });

      const logs: Array<unknown> = [];

      const logger = Logger.make(({ logLevel, message, cause, fiber }) =>
        logs.push({
          logLevel,
          message,
          read: fiber.getRef(References.CurrentLogAnnotations)["read"],
          defect: Cause.squash(cause),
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
});
