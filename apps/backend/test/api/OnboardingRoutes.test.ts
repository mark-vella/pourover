import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerError from "effect/http/HttpServerError";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect, it } from "@effect/vitest";

import { AuthenticationLive } from "../../src/api/Authentication.ts";
import { AuthRateLimit } from "../../src/api/AuthRateLimit.ts";
import { GatewayRoutes } from "../../src/api/GatewayRoutes.ts";
import { ActorLookup } from "../../src/auth/ActorLookup.ts";
import { ForwardsTest } from "../support/ForwardsTest.ts";
import { withLogLines } from "../support/withLogLines.ts";

type ServiceBinding = { readonly fetch: (request: Request) => Promise<Response> };

const gateway = Effect.gen(function* () {
  let actorLookups = 0;

  const bindAuthWorker = Effect.succeed({
    call: () => {
      actorLookups += 1;

      return Effect.fail(new Cloudflare.Workers.RpcCallError({ method: "call", cause: "unexpected" }));
    },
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

  const send = (request: Request, env: Record<string, ServiceBinding>) =>
    fetch.pipe(
      Effect.catchCause((cause) => Effect.map(HttpServerError.causeResponse(cause), ([response]) => response)),
      Effect.map((response) => HttpServerResponse.toWeb(response)),
      Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(request)),
      Effect.provideService(Cloudflare.Workers.WorkerEnvironment, env),
      Effect.scoped,
    );

  return { send, actorLookups: () => actorLookups };
});

const submitLine = '{"_tag":"Request","id":"1","tag":"Submit","payload":{"input":{"userId":"u-sam"}},"headers":[]}\n';

const headers = { cookie: "__Secure-better-auth.session_token=t1", "content-type": "application/ndjson" };

const submit = (path = "/api/onboarding/client") =>
  new Request(`https://api.example.com${path}`, { method: "POST", headers, body: submitLine });

const get = (path: string) => new Request(`https://api.example.com${path}`, { headers });

const text = (response: Response) => Effect.promise(() => response.text());

const finishingLine =
  '{"_tag":"Exit","requestId":"1","exit":{"_tag":"Success","value":{"reply":{"state":"finishing","next":["submit"]},"stream":"ClientOnboarding/u-sam","version":3}}}\n';

it.effect("returns the Onboarding Worker's status, NDJSON body and every Set-Cookie unchanged", () =>
  Effect.gen(function* () {
    const upstream = new Response(finishingLine, {
      status: 200,
      headers: [
        ["content-type", "application/ndjson"],
        ["set-cookie", "__Secure-better-auth.session_token=t2; Max-Age=604800; Path=/; HttpOnly; Secure; SameSite=Lax"],
        ["set-cookie", "__Secure-better-auth.session_data=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax"],
      ],
    });

    const { send, actorLookups } = yield* gateway;

    const response = yield* send(submit(), { Onboarding: { fetch: () => Promise.resolve(upstream) } });

    expect(response).toBe(upstream);
    const body = yield* text(response);
    expect({
      status: response.status,
      contentType: response.headers.get("content-type"),
      cookies: response.headers.getSetCookie(),
      body,
      actorLookups: actorLookups(),
    }).toStrictEqual({
      status: 200,
      contentType: "application/ndjson",
      cookies: [
        "__Secure-better-auth.session_token=t2; Max-Age=604800; Path=/; HttpOnly; Secure; SameSite=Lax",
        "__Secure-better-auth.session_data=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax",
      ],
      body: finishingLine,
      actorLookups: 0,
    });
  }),
);

it.effect("returns an Onboarding Worker error status and body unchanged", () =>
  Effect.gen(function* () {
    const { send } = yield* gateway;

    const response = yield* send(submit(), {
      Onboarding: { fetch: () => Promise.resolve(new Response("Not Found", { status: 404 })) },
    });

    const body = yield* text(response);
    expect({ status: response.status, body }).toStrictEqual({ status: 404, body: "Not Found" });
  }),
);

it.effect("hands the Onboarding Worker the original request with its URL, method, cookie and body", () =>
  Effect.gen(function* () {
    const incoming = submit();
    const received: Array<Request> = [];
    const { send } = yield* gateway;

    yield* send(incoming, {
      Onboarding: {
        fetch: (request) => {
          received.push(request);

          return Promise.resolve(new Response(null, { status: 204 }));
        },
      },
    });

    const [request] = received;
    expect(request).toBe(incoming);
    const body = yield* Effect.promise(() => Promise.resolve(request?.text()));
    expect({
      url: request?.url,
      method: request?.method,
      cookie: request?.headers.get("cookie"),
      body,
    }).toStrictEqual({
      url: "https://api.example.com/api/onboarding/client",
      method: "POST",
      cookie: "__Secure-better-auth.session_token=t1",
      body: submitLine,
    });
  }),
);

it.effect(
  "answers 503 with no detail and logs only the binding and error tag when the binding rejects or is missing",
  () =>
    Effect.gen(function* () {
      const { send } = yield* gateway;

      const { result, lines } = yield* withLogLines(
        Effect.all(
          [
            send(submit(), {
              Onboarding: { fetch: () => Promise.reject(new Error("connection lost; cookie=session_token=t1")) },
            }),
            send(submit(), {}),
          ],
          { concurrency: 1 },
        ),
      );

      const [rejected, missing] = result;
      const rejectedBody = yield* text(rejected);
      const missingBody = yield* text(missing);

      expect({
        responses: [
          { status: rejected.status, body: rejectedBody },
          { status: missing.status, body: missingBody },
        ],
        lines,
      }).toStrictEqual({
        responses: [
          { status: 503, body: "" },
          { status: 503, body: "" },
        ],
        lines: [
          'level=WARN message="Forward failed" binding=Onboarding error=ForwardRejected',
          'level=WARN message="Forward failed" binding=Onboarding error=NoSuchElementError',
        ],
      });
    }),
);

const upgrade = (path: string) =>
  new Request(`https://api.example.com${path}?read=%7B%7D`, {
    headers: { ...headers, upgrade: "websocket", connection: "Upgrade" },
  });

it.effect(
  "forwards POST /api/onboarding/client and a WebSocket upgrade on GET, answering 426 to a plain GET and 404 elsewhere",
  () =>
    Effect.gen(function* () {
      const forwarded: Array<string> = [];

      const binding: ServiceBinding = {
        fetch: (request) => {
          forwarded.push(
            `${request.method} ${new URL(request.url).pathname} upgrade=${request.headers.get("upgrade")}`,
          );

          return Promise.resolve(new Response("onboarding"));
        },
      };

      const { send } = yield* gateway;

      const responses = yield* Effect.forEach(
        [
          submit("/onboarding/client"),
          submit("/api/onboarding/client/submit"),
          get("/api/onboarding/client/progress"),
          upgrade("/api/onboarding/client/progress"),
          get("/api/onboarding/client"),
          upgrade("/api/onboarding/client"),
          submit("/api/onboarding/client"),
        ],
        (request) => Effect.map(send(request, { Onboarding: binding }), (response) => response.status),
        { concurrency: 1 },
      );

      expect({ responses, forwarded }).toStrictEqual({
        responses: [404, 404, 404, 404, 426, 200, 200],
        forwarded: ["GET /api/onboarding/client upgrade=websocket", "POST /api/onboarding/client upgrade=null"],
      });
    }),
);

it.effect("forwards the Domain client's POST /api/onboarding/client/ with its trailing slash", () =>
  Effect.gen(function* () {
    const forwarded: Array<string> = [];
    const { send } = yield* gateway;

    const response = yield* send(submit("/api/onboarding/client/"), {
      Onboarding: {
        fetch: (request) => {
          forwarded.push(`${request.method} ${new URL(request.url).pathname}`);

          return Promise.resolve(new Response(finishingLine));
        },
      },
    });

    expect({ status: response.status, forwarded }).toStrictEqual({
      status: 200,
      forwarded: ["POST /api/onboarding/client/"],
    });
  }),
);
