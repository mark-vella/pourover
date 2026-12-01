import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerError from "effect/http/HttpServerError";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import type * as RpcMessage from "effect/rpc/RpcMessage";
import * as TestClock from "effect/testing/TestClock";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect, it } from "@effect/vitest";

import type { Actor } from "@pourover/auth";
import { AuthRpcs, SessionLookupFailed } from "@pourover/auth/AuthRpcs";

import { AuthenticationLive } from "../../src/api/Authentication.ts";
import { AuthRateLimit } from "../../src/api/AuthRateLimit.ts";
import { GatewayRoutes } from "../../src/api/GatewayRoutes.ts";
import { ActorLookup } from "../../src/auth/ActorLookup.ts";
import { makeCloudflareNativeRpcHandler } from "../../src/rpc/CloudflareNativeRpcHandler.ts";
import { ForwardsTest } from "../support/ForwardsTest.ts";
import { withLogLines } from "../support/withLogLines.ts";
import { workerdEvents } from "../support/workerdEvents.ts";

type AuthStub = (
  request: RpcMessage.RequestEncoded,
) => Effect.Effect<ReadonlyArray<RpcMessage.FromServerEncoded>, Cloudflare.Workers.RpcCallError>;

const sessions: Record.ReadonlyRecord<string, Actor | null | "lookup-failed"> = {
  "session=ada": { userId: "user-ada", role: "client", status: "created" },
  "session=revoked": null,
  "session=db-down": "lookup-failed",
};

const authWorker = Effect.fnUntraced(function* (actors: typeof sessions) {
  const handlers = yield* AuthRpcs.toHandlers({
    GetActor: ({ cookie }) => {
      const found = Option.getOrNull(Record.get(actors, cookie));

      return found === "lookup-failed" ? Effect.fail(SessionLookupFailed.make({})) : Effect.succeed(found);
    },
  });

  const serverCall = yield* makeCloudflareNativeRpcHandler(AuthRpcs).pipe(Effect.provideContext(handlers));
  const calleeContext = yield* Effect.context();
  const received: Array<RpcMessage.RequestEncoded> = [];

  const stub: AuthStub = (request) => {
    received.push(structuredClone(request));

    return serverCall(structuredClone(request)).pipe(
      Effect.updateContext((_callerContext: Context.Context<never>) => calleeContext),
      Effect.map((batch) => structuredClone(batch)),
    );
  };

  return { stub, received };
});

const gateway = Effect.gen(function* () {
  let binds = 0;

  const bindAuthWorker = Effect.sync(() => {
    binds += 1;

    return {
      call: (request: RpcMessage.RequestEncoded) =>
        Effect.flatMap(Effect.serviceOption(Cloudflare.Workers.WorkerEnvironment), (env) => {
          const stub: AuthStub | undefined = Option.getOrUndefined(env)?.["Auth"];

          return stub === undefined
            ? Effect.fail(new Cloudflare.Workers.RpcCallError({ method: "call", cause: "binding missing" }))
            : stub(request);
        }),
    };
  });

  const fetch = yield* GatewayRoutes.pipe(
    Layer.provide(
      Layer.mergeAll(
        ForwardsTest,
        AuthRateLimit.layer,
        AuthenticationLive.pipe(Layer.provide(ActorLookup.layerWith(bindAuthWorker))),
      ),
    ),
    HttpRouter.toHttpEffect,
  );

  const send = (request: Request, env: Record.ReadonlyRecord<string, AuthStub>) =>
    fetch.pipe(
      Effect.catchCause((cause) => Effect.map(HttpServerError.causeResponse(cause), ([response]) => response)),
      Effect.map((response) => HttpServerResponse.toWeb(response)),
      Effect.flatMap((web) =>
        Effect.promise(() => web.text()).pipe(Effect.map((body) => ({ status: web.status, body }))),
      ),
      Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(request)),
      Effect.provideService(Cloudflare.Workers.WorkerEnvironment, env),
      Effect.scoped,
    );

  return { send, binds: () => binds };
});

const getMe = (headers: Record.ReadonlyRecord<string, string> = {}) =>
  new Request("https://api.example.com/api/me", { headers });

it.effect("answers GET /api/me with the actor the auth Worker resolves", () =>
  Effect.gen(function* () {
    const { stub } = yield* authWorker(sessions);
    const { send } = yield* gateway;

    const response = yield* send(getMe({ cookie: "session=ada" }), { Auth: stub });

    expect(response).toStrictEqual({
      status: 200,
      body: '{"userId":"user-ada","role":"client","status":"created"}',
    });
  }),
);

it.effect("answers 401 when the auth Worker finds no session", () =>
  Effect.gen(function* () {
    const { stub } = yield* authWorker(sessions);
    const { send } = yield* gateway;

    const revoked = yield* send(getMe({ cookie: "session=revoked" }), { Auth: stub });
    const anonymous = yield* send(getMe(), { Auth: stub });
    const responses = [revoked, anonymous];

    expect(responses).toStrictEqual([
      { status: 401, body: '{"_tag":"Unauthorized"}' },
      { status: 401, body: '{"_tag":"Unauthorized"}' },
    ]);
  }),
);

it.effect("answers 503 when the auth Worker cannot look the session up, logging the error tag but not the cookie", () =>
  Effect.gen(function* () {
    const { stub } = yield* authWorker(sessions);
    const { send } = yield* gateway;

    const { result, lines } = yield* withLogLines(send(getMe({ cookie: "session=db-down" }), { Auth: stub }));

    expect({ response: result, lines }).toStrictEqual({
      response: { status: 503, body: '{"_tag":"AuthenticationUnavailable"}' },
      lines: ['level=WARN message="Actor lookup failed" operation=GetActor error=SessionLookupFailed'],
    });
  }),
);

it.effect("answers 503 when the auth Worker binding fails, logging the error tag but not the cookie", () =>
  Effect.gen(function* () {
    const { send } = yield* gateway;

    const { result, lines } = yield* withLogLines(send(getMe({ cookie: "session=ada" }), {}));

    expect({ response: result, lines }).toStrictEqual({
      response: { status: 503, body: '{"_tag":"AuthenticationUnavailable"}' },
      lines: ['level=WARN message="Actor lookup failed" operation=GetActor error=RpcClientError'],
    });
  }),
);

it.effect(
  "answers 503 when the auth Worker has not answered the session lookup after 4 seconds, logging the timeout",
  () =>
    Effect.gen(function* () {
      const { send } = yield* gateway;

      const request = yield* withLogLines(send(getMe({ cookie: "session=ada" }), { Auth: () => Effect.never })).pipe(
        Effect.forkChild,
      );

      yield* TestClock.adjust("3999 millis");
      const pendingAt3999ms = yield* Effect.sync(() => request.pollUnsafe() === undefined);
      yield* TestClock.adjust("1 milli");
      const { result, lines } = yield* Fiber.join(request);

      expect({ pendingAt3999ms, response: result, lines }).toStrictEqual({
        pendingAt3999ms: true,
        response: { status: 503, body: '{"_tag":"AuthenticationUnavailable"}' },
        lines: ['level=WARN message="Actor lookup failed" operation=GetActor error=TimeoutError'],
      });
    }),
);

it.effect("sends the auth Worker only the cookie header", () =>
  Effect.gen(function* () {
    const { stub, received } = yield* authWorker(sessions);
    const { send } = yield* gateway;

    yield* send(getMe({ cookie: "session=ada", authorization: "Bearer leaked", "x-forwarded-for": "203.0.113.7" }), {
      Auth: stub,
    });

    expect(received).toMatchObject([{ tag: "GetActor", payload: { cookie: "session=ada" }, headers: [] }]);
  }),
);

it.effect("binds the auth Worker once and resolves its stub on each request", () =>
  Effect.gen(function* () {
    const first = yield* authWorker(sessions);

    const second = yield* authWorker({
      ...sessions,
      "session=ada": { userId: "user-ada-2", role: "client", status: "onboarded" },
    });

    const { send, binds } = yield* gateway;

    const firstResponse = yield* send(getMe({ cookie: "session=ada" }), { Auth: first.stub });
    const secondResponse = yield* send(getMe({ cookie: "session=ada" }), { Auth: second.stub });
    const responses = [firstResponse, secondResponse];

    expect({ binds: binds(), responses }).toStrictEqual({
      binds: 1,
      responses: [
        { status: 200, body: '{"userId":"user-ada","role":"client","status":"created"}' },
        { status: 200, body: '{"userId":"user-ada-2","role":"client","status":"onboarded"}' },
      ],
    });
  }),
);

it.live("answers overlapping GET /api/me requests after the events that built both Workers have ended", () =>
  Effect.gen(function* () {
    const { serve, enter } = workerdEvents();
    const { stub } = yield* serve("auth: first event", authWorker(sessions));
    const { send } = yield* serve("gateway: first event", gateway);

    const me = (event: string, cookie: string) =>
      serve(
        event,
        send(getMe({ cookie }), {
          Auth: (request) => serve(`auth: ${event}`, stub(request)).pipe(Effect.tap(() => enter(event))),
        }),
      ).pipe(Effect.forkChild);

    const ada = yield* me("gateway: ada", "session=ada");
    const revoked = yield* me("gateway: revoked", "session=revoked");

    const responses = yield* Effect.all([Fiber.join(ada), Fiber.join(revoked)], { concurrency: 1 }).pipe(
      Effect.timeoutOption("1 second"),
    );

    expect(responses).toStrictEqual(
      Option.some([
        { status: 200, body: '{"userId":"user-ada","role":"client","status":"created"}' },
        { status: 401, body: '{"_tag":"Unauthorized"}' },
      ]),
    );
  }),
);
