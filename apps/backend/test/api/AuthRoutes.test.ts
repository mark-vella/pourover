import * as Array from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerError from "effect/http/HttpServerError";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect, it } from "@effect/vitest";

import { AuthenticationLive } from "../../src/api/Authentication.ts";
import { AUTH_NETWORK_RATE_LIMIT, AUTH_RATE_LIMIT, AuthRateLimit } from "../../src/api/AuthRateLimit.ts";
import { GatewayRoutes } from "../../src/api/GatewayRoutes.ts";
import { ActorLookup } from "../../src/auth/ActorLookup.ts";
import { ForwardsTest } from "../support/ForwardsTest.ts";
import { withLogLines } from "../support/withLogLines.ts";

type ServiceBinding = { readonly fetch: (request: Request) => Promise<Response> };

type RateLimitBinding = {
  readonly limit: (options: { readonly key: string }) => Promise<{ readonly success: boolean }>;
};

const gateway = Effect.gen(function* () {
  let rpcCalls = 0;

  const bindAuthWorker = Effect.succeed({
    call: () => {
      rpcCalls += 1;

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

  const send = (request: Request, env: Record<string, ServiceBinding | RateLimitBinding>) =>
    fetch.pipe(
      Effect.catchCause((cause) => Effect.map(HttpServerError.causeResponse(cause), ([response]) => response)),
      Effect.map((response) => HttpServerResponse.toWeb(response)),
      Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(request)),
      Effect.provideService(Cloudflare.Workers.WorkerEnvironment, env),
      Effect.scoped,
    );

  return { send, rpcCalls: () => rpcCalls };
});

const signIn = (init: RequestInit = {}) =>
  new Request("https://api.example.com/api/auth/sign-in/email?callbackURL=%2Fhome", {
    method: "POST",
    redirect: "manual",
    headers: { cookie: "better-auth.state=s1", "content-type": "application/json" },
    body: '{"email":"ada@example.com","password":"correct horse"}',
    ...init,
  });

const text = (response: Response) => Effect.promise(() => response.text());

const abortableSignIn = () => {
  const client = new AbortController();

  return { request: signIn({ signal: client.signal }), abort: () => client.abort() };
};

it.effect("returns the auth Worker's redirect, Location and every Set-Cookie unchanged", () =>
  Effect.gen(function* () {
    const upstream = new Response("redirecting", {
      status: 302,
      headers: [
        ["location", "https://app.example.com/?verified=true"],
        ["set-cookie", "__Secure-better-auth.session_token=t1; Max-Age=604800; Path=/; HttpOnly; Secure; SameSite=Lax"],
        ["set-cookie", "__Secure-better-auth.dont_remember=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax"],
      ],
    });

    const { send } = yield* gateway;

    const response = yield* send(signIn(), { Auth: { fetch: () => Promise.resolve(upstream) } });

    expect(response).toBe(upstream);
    const body = yield* text(response);
    expect({
      status: response.status,
      location: response.headers.get("location"),
      cookies: response.headers.getSetCookie(),
      body,
    }).toStrictEqual({
      status: 302,
      location: "https://app.example.com/?verified=true",
      cookies: [
        "__Secure-better-auth.session_token=t1; Max-Age=604800; Path=/; HttpOnly; Secure; SameSite=Lax",
        "__Secure-better-auth.dont_remember=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax",
      ],
      body: "redirecting",
    });
  }),
);

it.effect("hands the auth Worker the original request with its redirect mode, URL, method and body", () =>
  Effect.gen(function* () {
    const incoming = signIn();
    const received: globalThis.Array<Request> = [];
    const { send } = yield* gateway;

    yield* send(incoming, {
      Auth: {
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
      redirect: request?.redirect,
      url: request?.url,
      method: request?.method,
      body,
    }).toStrictEqual({
      redirect: "manual",
      url: "https://api.example.com/api/auth/sign-in/email?callbackURL=%2Fhome",
      method: "POST",
      body: '{"email":"ada@example.com","password":"correct horse"}',
    });
  }),
);

it.effect("answers 503 with no detail when the auth Worker binding rejects or is missing", () =>
  Effect.gen(function* () {
    const { send } = yield* gateway;

    const rejected = yield* send(signIn(), {
      Auth: { fetch: () => Promise.reject(new Error("connection lost; cookie=better-auth.state=s1")) },
    });

    const missing = yield* send(signIn(), {});

    const rejectedBody = yield* text(rejected);
    const missingBody = yield* text(missing);

    expect([
      { status: rejected.status, body: rejectedBody },
      { status: missing.status, body: missingBody },
    ]).toStrictEqual([
      { status: 503, body: "" },
      { status: 503, body: "" },
    ]);
  }),
);

it.effect("propagates the client's abort to the forwarded request", () =>
  Effect.gen(function* () {
    const { request: incoming, abort } = abortableSignIn();
    const forwarded = yield* Deferred.make<Request>();
    const { send } = yield* gateway;

    const pending = yield* Effect.forkChild(
      send(incoming, {
        Auth: {
          fetch: (request) => {
            Deferred.doneUnsafe(forwarded, Effect.succeed(request));

            // oxlint-disable-next-line effecttsgo/new-promise -- the Auth service binding's fetch returns a Promise<Response>; this one never settles, so only the client's abort ends it.
            return new Promise<Response>(() => {});
          },
        },
      }),
    );

    const request = yield* Deferred.await(forwarded);
    const abortedBefore = request.signal.aborted;
    abort();

    expect({ abortedBefore, abortedAfter: request.signal.aborted }).toStrictEqual({
      abortedBefore: false,
      abortedAfter: true,
    });
    yield* Fiber.interrupt(pending);
  }),
);

it.effect("forwards only /api/auth/* and answers 404 for unknown paths without calling the auth Worker", () =>
  Effect.gen(function* () {
    const forwarded: globalThis.Array<string> = [];

    const binding: ServiceBinding = {
      fetch: (request) => {
        forwarded.push(new URL(request.url).pathname);

        return Promise.resolve(new Response("auth"));
      },
    };

    const { send, rpcCalls } = yield* gateway;

    const statuses: globalThis.Array<number> = [];

    for (const path of ["/api/auth/get-session", "/api/authx", "/api", "/rpc", "/unknown"]) {
      const response = yield* send(new Request(`https://api.example.com${path}`), { Auth: binding });
      statuses.push(response.status);
    }

    expect({ statuses, forwarded, rpcCalls: rpcCalls() }).toStrictEqual({
      statuses: [200, 404, 404, 404, 404],
      forwarded: ["/api/auth/get-session"],
      rpcCalls: 0,
    });
  }),
);

/** A limiter that admits the first `admitted` calls for each key, as Cloudflare's does, and records every key. */
const countingLimiter = (admitted: number) => {
  const keys: globalThis.Array<string> = [];

  const binding: RateLimitBinding = {
    limit: ({ key }) => {
      keys.push(key);

      return Promise.resolve({ success: Array.length(Array.filter(keys, (counted) => counted === key)) <= admitted });
    },
  };

  return { binding, keys };
};

const recordingAuth = () => {
  const forwarded: globalThis.Array<string> = [];

  const binding: ServiceBinding = {
    fetch: (request) => {
      forwarded.push(`${request.method} ${new URL(request.url).pathname}`);

      return Promise.resolve(new Response(null, { status: 204 }));
    },
  };

  return { binding, forwarded };
};

const signInFrom = (address: string) =>
  signIn({ headers: { "cf-connecting-ip": address, "content-type": "application/json" } });

it.effect("answers 429 without calling the auth Worker once the limiter refuses a client's auth write", () =>
  Effect.gen(function* () {
    const limiter = countingLimiter(2);
    const auth = recordingAuth();
    const { send } = yield* gateway;
    const env = { Auth: auth.binding, [AUTH_RATE_LIMIT]: limiter.binding };

    const statuses = yield* Effect.forEach(
      [1, 2, 3],
      () => Effect.map(send(signInFrom("203.0.113.7"), env), ({ status }) => status),
      { concurrency: 1 },
    );

    const refused = yield* send(signInFrom("203.0.113.7"), env);
    const refusedBody = yield* text(refused);

    expect({
      statuses,
      refused: {
        status: refused.status,
        type: refused.headers.get("content-type"),
        retryAfter: refused.headers.get("retry-after"),
        body: refusedBody,
      },
      forwarded: auth.forwarded,
      keys: limiter.keys,
    }).toStrictEqual({
      statuses: [204, 204, 429],
      refused: { status: 429, type: "application/json", retryAfter: "60", body: '{"code":"TOO_MANY_REQUESTS"}' },
      forwarded: ["POST /api/auth/sign-in/email", "POST /api/auth/sign-in/email"],
      keys: ["203.0.113.7", "203.0.113.7", "203.0.113.7", "203.0.113.7"],
    });
  }),
);

it.effect(
  "refuses a client's eleventh reset request, and then its reset and change writes, under one auth write budget",
  () =>
    Effect.gen(function* () {
      const limiter = countingLimiter(10);
      const auth = recordingAuth();
      const { send } = yield* gateway;
      const env = { Auth: auth.binding, [AUTH_RATE_LIMIT]: limiter.binding };

      const resetRequest = () =>
        new Request("https://app.example.com/api/auth/request-password-reset", {
          method: "POST",
          headers: { "cf-connecting-ip": "198.51.100.23", "content-type": "application/json" },
          body: '{"email":"ada@example.com"}',
        });

      const resets = yield* Effect.forEach(
        Array.range(1, 11),
        () => Effect.map(send(resetRequest(), env), ({ status }) => status),
        { concurrency: 1 },
      );

      const others = yield* Effect.forEach(
        ["/api/auth/reset-password", "/api/auth/change-password"],
        (path) =>
          Effect.map(
            send(
              new Request(`https://app.example.com${path}`, {
                method: "POST",
                headers: { "cf-connecting-ip": "198.51.100.23" },
              }),
              env,
            ),
            ({ status }) => `${path} ${status}`,
          ),
        { concurrency: 1 },
      );

      expect({ resets, others, forwarded: auth.forwarded.length }).toStrictEqual({
        resets: [204, 204, 204, 204, 204, 204, 204, 204, 204, 204, 429],
        others: ["/api/auth/reset-password 429", "/api/auth/change-password 429"],
        forwarded: 10,
      });
    }),
);

it.effect("counts six sign-ins from six addresses of one IPv6 /64 as one client", () =>
  Effect.gen(function* () {
    const limiter = countingLimiter(5);
    const auth = recordingAuth();
    const { send } = yield* gateway;
    const env = { Auth: auth.binding, [AUTH_RATE_LIMIT]: limiter.binding };

    const oneSlash64 = Effect.forEach(
      [
        "2001:db8:1:2::1",
        "2001:db8:1:2::2",
        "2001:db8:1:2::a:b",
        "2001:db8:1:2:0:ffff:0:1",
        "2001:db8:1:2:ffff:ffff:ffff:ffff",
        "2001:DB8:1:2::6",
      ],
      (address) => Effect.map(send(signInFrom(address), env), ({ status }) => status),
      { concurrency: 1 },
    );

    const statuses = yield* oneSlash64;

    expect({ statuses, keys: limiter.keys }).toStrictEqual({
      statuses: [204, 204, 204, 204, 204, 429],
      keys: [
        "2001:db8:1:2::/64",
        "2001:db8:1:2::/64",
        "2001:db8:1:2::/64",
        "2001:db8:1:2::/64",
        "2001:db8:1:2::/64",
        "2001:db8:1:2::/64",
      ],
    });
  }),
);

it.effect("counts six sign-ins from six IPv6 /64s of one /48 against the /48's budget too", () =>
  Effect.gen(function* () {
    const clients = countingLimiter(5);
    const networks = countingLimiter(5);
    const auth = recordingAuth();
    const { send } = yield* gateway;
    const env = { Auth: auth.binding, [AUTH_RATE_LIMIT]: clients.binding, [AUTH_NETWORK_RATE_LIMIT]: networks.binding };

    const statuses = yield* Effect.forEach(
      Array.range(1, 6),
      (subnet) => Effect.map(send(signInFrom(`2001:470:1:${subnet}::1`), env), ({ status }) => status),
      { concurrency: 1 },
    );

    expect({ statuses, clientKeys: Array.dedupe(clients.keys).length, networkKeys: networks.keys }).toStrictEqual({
      statuses: [204, 204, 204, 204, 204, 429],
      clientKeys: 6,
      networkKeys: [
        "2001:470:1::/48",
        "2001:470:1::/48",
        "2001:470:1::/48",
        "2001:470:1::/48",
        "2001:470:1::/48",
        "2001:470:1::/48",
      ],
    });
  }),
);

it.effect(
  "gives each /64 of a /48 its own client budget, and spends nothing of the /48's once a client is refused",
  () =>
    Effect.gen(function* () {
      const clients = countingLimiter(10);
      const networks = countingLimiter(100);
      const auth = recordingAuth();
      const { send } = yield* gateway;

      const env = {
        Auth: auth.binding,
        [AUTH_RATE_LIMIT]: clients.binding,
        [AUTH_NETWORK_RATE_LIMIT]: networks.binding,
      };

      const signInsFrom = (subnet: number) =>
        Effect.forEach(
          Array.range(1, 11),
          (host) => Effect.map(send(signInFrom(`2001:db8:1:${subnet}::${host}`), env), ({ status }) => status),
          { concurrency: 1 },
        );

      const home = yield* signInsFrom(2);
      const neighbour = yield* signInsFrom(3);

      const tenThenRefused = [204, 204, 204, 204, 204, 204, 204, 204, 204, 204, 429];

      expect({ home, neighbour, networkSpent: networks.keys.length }).toStrictEqual({
        home: tenThenRefused,
        neighbour: tenThenRefused,
        networkSpent: 20,
      });
    }),
);

it.effect("counts a 6to4 or Teredo address on its own budget, under no /48, never on the IPv4 address it carries", () =>
  Effect.gen(function* () {
    const clients = countingLimiter(2);
    const networks = countingLimiter(100);
    const auth = recordingAuth();
    const { send } = yield* gateway;
    const env = { Auth: auth.binding, [AUTH_RATE_LIMIT]: clients.binding, [AUTH_NETWORK_RATE_LIMIT]: networks.binding };

    const statusesFrom = (addresses: ReadonlyArray<string>) =>
      Effect.forEach(addresses, (address) => Effect.map(send(signInFrom(address), env), ({ status }) => status), {
        concurrency: 1,
      });

    // Each carries 203.0.113.7: two /64s of one 6to4 site, and one Teredo client through two servers.
    const sixToFour = yield* statusesFrom(["2002:cb00:7107::1", "2002:cb00:7107:1::1", "2002:cb00:7107::2"]);

    const teredo = yield* statusesFrom([
      "2001:0:4136:e378:8000:63bf:34ff:8ef8",
      "2001:0:c633:6401:8000:63bf:34ff:8ef8",
      "2001:0:4136:e378:8000:63bf:34ff:8ef8",
    ]);

    const native = yield* statusesFrom(["203.0.113.7"]);

    expect({ sixToFour, teredo, native, networkKeys: networks.keys }).toStrictEqual({
      sixToFour: [204, 204, 429],
      teredo: [204, 204, 429],
      native: [204],
      networkKeys: [],
    });
  }),
);

it.effect("counts no read, and counts a write without a usable CF-Connecting-IP under one shared key", () =>
  Effect.gen(function* () {
    const limiter = countingLimiter(10);
    const auth = recordingAuth();
    const { send } = yield* gateway;
    const env = { Auth: auth.binding, [AUTH_RATE_LIMIT]: limiter.binding };

    const { lines } = yield* withLogLines(
      Effect.gen(function* () {
        yield* send(new Request("https://api.example.com/api/auth/get-session"), env);
        yield* send(new Request("https://api.example.com/api/auth/magic-link/verify?token=t", { method: "HEAD" }), env);
        yield* send(signIn(), env);
        yield* send(signInFrom("2001:db8:1:2::1, 198.51.100.9"), env);
      }),
    );

    expect({ forwarded: auth.forwarded, keys: limiter.keys, lines }).toStrictEqual({
      forwarded: [
        "GET /api/auth/get-session",
        "HEAD /api/auth/magic-link/verify",
        "POST /api/auth/sign-in/email",
        "POST /api/auth/sign-in/email",
      ],
      keys: ["unknown", "unknown"],
      lines: [
        'level=WARN message="Auth rate limit key unusable" reason=absent',
        'level=WARN message="Auth rate limit key unusable" reason=unparseable',
      ],
    });
  }),
);

/** A limiter binding that rejects with a message naming the client, as nothing says Cloudflare's cannot. */
const rejectingLimiter: RateLimitBinding = {
  limit: ({ key }) => Promise.reject(new Error(`limiter down for 2001:db8:1:2::1 under ${key}`)),
};

it.effect.each([
  { failing: AUTH_RATE_LIMIT, clientSpent: [] },
  { failing: AUTH_NETWORK_RATE_LIMIT, clientSpent: ["2001:db8:1:2::/64"] },
])(
  "answers 503 without calling the auth Worker when $failing rejects, and logs which one, redacted",
  ({ failing, clientSpent }) =>
    Effect.gen(function* () {
      const clients = countingLimiter(10);
      const networks = countingLimiter(100);
      const auth = recordingAuth();
      const { send } = yield* gateway;

      const env = {
        Auth: auth.binding,
        [AUTH_RATE_LIMIT]: clients.binding,
        [AUTH_NETWORK_RATE_LIMIT]: networks.binding,
        [failing]: rejectingLimiter,
      };

      const { result: response, lines } = yield* withLogLines(send(signInFrom("2001:db8:1:2::1"), env));

      const body = yield* text(response);

      expect({
        status: response.status,
        body,
        forwarded: auth.forwarded,
        clientSpent: clients.keys,
        lines,
      }).toStrictEqual({
        status: 503,
        body: "",
        forwarded: [],
        clientSpent,
        lines: [`level=ERROR message="Auth rate limit failed" message=<redacted> binding=${failing} error=Error`],
      });
    }),
);
