import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as RpcServer from "effect/rpc/RpcServer";
import * as Socket from "effect/socket/Socket";
import * as TestClock from "effect/testing/TestClock";

import * as Domain from "@alchemy.run/domain";
import { describe, expect, it } from "@effect/vitest";

import type { Actor } from "@pourover/auth/Identity";
import { DeleteAccount } from "@pourover/onboarding/Client/DeleteAccount.command";
import { Submit } from "@pourover/onboarding/Client/Submit.command";
import { ClientCommandId, ClientCommandIdRefused, makeClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { CurrentActor } from "@pourover/onboarding/CurrentActor.context";
import { OnboardingForbidden } from "@pourover/onboarding/OnboardingForbidden.rejection";
import type { Progress } from "@pourover/onboarding/Progress";
import { Session } from "@pourover/onboarding/Session.middleware";
import { StepNotAllowed } from "@pourover/onboarding/StepNotAllowed.rejection";
import { UserId } from "@pourover/onboarding/UserId";

import { Onboarding } from "./Onboarding.ts";

const APP = "https://app.test";

const sam = UserId.make("u-sam");

const samActor: Actor = { userId: sam, role: "client", status: "created" };

const readyToSubmit: Progress = { state: "in-progress", next: ["submit"] };

const finishing: Progress = { state: "finishing", next: ["submit"] };

type SubmitHandler = () => Effect.Effect<
  { readonly reply: Progress },
  ReturnType<typeof StepNotAllowed.make> | Domain.CommandIdReused | Domain.ConsistencyTimeout
>;

const stream = `ClientOnboarding/${sam}`;

const signedIn = Layer.succeed(
  Session,
  Session.of((effect) => Effect.provideService(effect, CurrentActor, samActor)),
);

const refusingCommandIds = Layer.succeed(
  Session,
  Session.of(() => Effect.fail(ClientCommandIdRefused.make({}))),
);

const rpcServer = (submit: SubmitHandler, session: Layer.Layer<Session>) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(
        RpcServer.layerHttp({
          group: RpcGroup.make(Submit.rpc),
          path: "/api/onboarding/client",
          protocol: "http",
        }).pipe(
          Layer.provide(
            RpcGroup.make(Submit.rpc).toLayerHandler("Submit", () =>
              submit().pipe(
                Effect.map(({ reply }) => ({ reply, stream, version: 4, commits: [{ stream, version: 4 }] })),
              ),
            ),
          ),
          Layer.provide([session, RpcSerialization.layerNdjson]),
        ),
        { disableLogger: true },
      ),
    ),
    (server) => Effect.promise(() => server.dispose()),
  ).pipe(
    Effect.map(
      (server): typeof globalThis.fetch =>
        (input, init) =>
          server.handler(new Request(input, init)),
    ),
  );

type DeleteAnswer = Effect.Effect<{ readonly reply: Progress }, ReturnType<typeof OnboardingForbidden.make>>;

const deleteServer = Effect.fnUntraced(function* (answer: DeleteAnswer) {
  const received = yield* Ref.make<ReadonlyArray<unknown>>([]);

  const server = yield* Effect.acquireRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(
        RpcServer.layerHttp({
          group: RpcGroup.make(DeleteAccount.rpc),
          path: "/api/onboarding/client",
          protocol: "http",
        }).pipe(
          Layer.provide(
            RpcGroup.make(DeleteAccount.rpc).toLayerHandler("DeleteAccount", (payload) =>
              Ref.update(received, (all) => [...all, payload]).pipe(
                Effect.andThen(answer),
                Effect.map(({ reply }) => ({ reply, stream, version: 7, commits: [{ stream, version: 7 }] })),
              ),
            ),
          ),
          Layer.provide([signedIn, RpcSerialization.layerNdjson]),
        ),
        { disableLogger: true },
      ),
    ),
    (handler) => Effect.promise(() => handler.dispose()),
  );

  const fetch: typeof globalThis.fetch = (input, init) => server.handler(new Request(input, init));

  return { fetch, received: Ref.get(received) };
});

const onboardingOver = (fetch: typeof globalThis.fetch) =>
  Layer.build(
    Onboarding.layerAt(APP).pipe(
      Layer.provide(FetchHttpClient.layer),
      Layer.provide([Layer.succeed(FetchHttpClient.Fetch, fetch), Socket.layerWebSocketConstructorGlobal]),
    ),
  ).pipe(Effect.map((context) => Context.get(context, Onboarding)));

const submitOver = Effect.fnUntraced(function* (fetch: typeof globalThis.fetch) {
  const onboarding = yield* onboardingOver(fetch);
  const commandId = yield* makeClientCommandId(sam);

  return { submit: onboarding.submit({ userId: sam, commandId }) };
});

describe("Onboarding", () => {
  it.effect("returns the reply's progress", () =>
    Effect.gen(function* () {
      const fetch = yield* rpcServer(() => Effect.succeed({ reply: finishing }), signedIn);
      const { submit } = yield* submitOver(fetch);

      const progress = yield* submit;

      expect(progress).toStrictEqual(finishing);
    }),
  );

  it.effect("keeps a rejection typed, with its fields", () =>
    Effect.gen(function* () {
      const fetch = yield* rpcServer(
        () => Effect.fail(StepNotAllowed.make({ step: "submit", progress: readyToSubmit })),
        signedIn,
      );

      const { submit } = yield* submitOver(fetch);

      const error = yield* Effect.flip(submit);

      expect(error).toStrictEqual(StepNotAllowed.make({ step: "submit", progress: readyToSubmit }));
    }),
  );

  it.effect("fails a call with no answer within 20 seconds with OnboardingUnavailable", () =>
    Effect.gen(function* () {
      const arrived = yield* Deferred.make<void>();

      const fetch = yield* rpcServer(
        () => Deferred.succeed(arrived, undefined).pipe(Effect.andThen(Effect.never)),
        signedIn,
      );

      const { submit } = yield* submitOver(fetch);

      const call = yield* Effect.forkChild(submit);

      yield* Deferred.await(arrived);

      yield* TestClock.adjust("19999 millis");
      const before = call.pollUnsafe();

      yield* TestClock.adjust("1 millis");
      const error = yield* call.pipe(Fiber.join, Effect.flip);

      expect({ before, error: error._tag }).toStrictEqual({ before: undefined, error: "OnboardingUnavailable" });
    }),
  );

  it.effect("reports the gateway's empty 503 for an unreachable Onboarding Worker as OnboardingUnavailable", () =>
    Effect.gen(function* () {
      const { submit } = yield* submitOver(() => Promise.resolve(new Response(null, { status: 503 })));

      const error = yield* Effect.flip(submit);

      expect(error._tag).toBe("OnboardingUnavailable");
    }),
  );

  it.effect("dies when Session refuses the command id, which only a bug in the app sends", () =>
    Effect.gen(function* () {
      const fetch = yield* rpcServer(() => Effect.succeed({ reply: finishing }), refusingCommandIds);
      const { submit } = yield* submitOver(fetch);

      const cause = yield* submit.pipe(Effect.sandbox, Effect.flip);

      expect({ dies: Cause.hasDies(cause), defect: Cause.squash(cause) }).toStrictEqual({
        dies: true,
        defect: ClientCommandIdRefused.make({}),
      });
    }),
  );

  it.effect(
    "dies when the server refuses the command id as sent before with another input, which only a bug in the app sends",
    () =>
      Effect.gen(function* () {
        const reused = Domain.CommandIdReused.make({ commandId: "u-sam:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d" });
        const fetch = yield* rpcServer(() => Effect.fail(reused), signedIn);
        const { submit } = yield* submitOver(fetch);

        const cause = yield* submit.pipe(Effect.sandbox, Effect.flip);

        expect({ dies: Cause.hasDies(cause), defect: Cause.squash(cause) }).toStrictEqual({
          dies: true,
          defect: reused,
        });
      }),
  );

  it.effect("dies on ConsistencyTimeout, which only a strong command gets and the app sends eventual ones", () =>
    Effect.gen(function* () {
      const timedOut = Domain.ConsistencyTimeout.make({ view: "ClientProgress", key: sam, stream, version: 4 });
      const fetch = yield* rpcServer(() => Effect.fail(timedOut), signedIn);
      const { submit } = yield* submitOver(fetch);

      const cause = yield* submit.pipe(Effect.sandbox, Effect.flip);

      expect({ dies: Cause.hasDies(cause), defect: Cause.squash(cause) }).toStrictEqual({
        dies: true,
        defect: timedOut,
      });
    }),
  );

  describe("deleteAccount", () => {
    const erased: Progress = { state: "not-started", next: [] };

    const commandId = ClientCommandId.make("u-sam:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");

    it.effect("sends DeleteAccount for the target under the caller's command id and returns the reply", () =>
      Effect.gen(function* () {
        const { fetch, received } = yield* deleteServer(Effect.succeed({ reply: erased }));
        const onboarding = yield* onboardingOver(fetch);

        const progress = yield* onboarding.deleteAccount({ userId: sam, commandId });
        const payloads = yield* received;

        expect({ progress, payloads }).toStrictEqual({
          progress: erased,
          payloads: [
            {
              commandId: "u-sam:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d",
              input: { userId: "u-sam" },
              consistency: "eventual",
            },
          ],
        });
      }),
    );

    it.effect("keeps OnboardingForbidden typed", () =>
      Effect.gen(function* () {
        const { fetch } = yield* deleteServer(OnboardingForbidden.make({}).pipe(Effect.fail));
        const onboarding = yield* onboardingOver(fetch);

        const error = yield* Effect.flip(onboarding.deleteAccount({ userId: sam, commandId }));

        expect(error._tag).toBe("OnboardingForbidden");
      }),
    );

    it.effect("reports the gateway's empty 503 as OnboardingUnavailable", () =>
      Effect.gen(function* () {
        const onboarding = yield* onboardingOver(() => Promise.resolve(new Response(null, { status: 503 })));

        const error = yield* Effect.flip(onboarding.deleteAccount({ userId: sam, commandId }));

        expect(error._tag).toBe("OnboardingUnavailable");
      }),
    );

    it.effect("fails a call with no answer within 20 seconds with OnboardingUnavailable", () =>
      Effect.gen(function* () {
        const arrived = yield* Deferred.make<void>();
        const { fetch } = yield* deleteServer(Deferred.succeed(arrived, undefined).pipe(Effect.andThen(Effect.never)));
        const onboarding = yield* onboardingOver(fetch);

        const call = yield* Effect.forkChild(onboarding.deleteAccount({ userId: sam, commandId }));

        yield* Deferred.await(arrived);

        yield* TestClock.adjust("19999 millis");
        const before = call.pollUnsafe();

        yield* TestClock.adjust("1 millis");
        const error = yield* call.pipe(Fiber.join, Effect.flip);

        expect({ before, error: error._tag }).toStrictEqual({ before: undefined, error: "OnboardingUnavailable" });
      }),
    );
  });
});
