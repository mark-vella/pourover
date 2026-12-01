import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Cookies from "effect/http/Cookies";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import { decodeJwt } from "jose";

import { assert, describe, it } from "@effect/vitest";

import {
  type Answer,
  FixtureNotReady,
  WorkerNotRegistered,
  assertionFor,
  makeSigner,
  ready,
  registered,
  send,
} from "../../local/backoffice/client.ts";

const answering = (statuses: ReadonlyArray<number>) => {
  const served = { requests: 0 };

  const request = Effect.sync((): Answer => {
    const status = statuses[Math.min(served.requests, statuses.length - 1)] ?? 503;
    served.requests += 1;

    return { status, text: `status ${status}`, cookie: "", responseCookies: Cookies.empty, location: undefined };
  });

  return { served, request };
};

const notFound =
  'Worker "pouroverbackofficewebsitenourlm7hb3htfmq4vtfepp6nprh45" not found. Make sure the worker is running locally.';

const answeringTexts = (answers: ReadonlyArray<readonly [number, string]>) => {
  const served = { requests: 0 };

  const request = Effect.sync((): Answer => {
    const [status, text] = answers[Math.min(served.requests, answers.length - 1)] ?? [503, notFound];
    served.requests += 1;

    return { status, text, cookie: "", responseCookies: Cookies.empty, location: undefined };
  });

  return { served, request };
};

describe("assertionFor", () => {
  it.effect("signs with the clock's time when it runs, not when it is built", () =>
    Effect.gen(function* () {
      const signer = yield* makeSigner("k1");
      const assertion = assertionFor(signer, "owner@example.test");

      yield* TestClock.adjust("100 seconds");
      const first = yield* assertion;
      yield* TestClock.adjust("50 seconds");
      const second = yield* assertion;

      const times = Array.map([first, second], (token) => {
        const { iat, nbf, exp } = decodeJwt(token);

        return { iat, nbf, exp };
      });

      assert.deepStrictEqual(times, [
        { iat: 95, nbf: 95, exp: 700 },
        { iat: 145, nbf: 145, exp: 750 },
      ]);
    }),
  );
});

describe("send", () => {
  it.effect("keeps response cookie scope separately from authenticated request pairs", () =>
    Effect.gen(function* () {
      const responses = [
        ["better-auth.session_token=synthetic; Path=/; HttpOnly; Secure"],
        ["better-auth.session_token=synthetic; Domain=example.test; Path=/; HttpOnly; Secure"],
        ["theme=dark; Domain=example.test; Path=/", "better-auth.session_token=synthetic; Path=/; HttpOnly; Secure"],
        ["theme=dark; Domain=example.test; Path=/"],
      ];

      const answers = yield* Effect.forEach(
        responses,
        (setCookies) => {
          const headers = new Headers();

          for (const cookie of setCookies) {
            headers.append("set-cookie", cookie);
          }

          const client = HttpClient.make((request) =>
            Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 302, headers }))),
          );

          return send(HttpClientRequest.get("https://website.example.test/api/auth/magic-link/verify")).pipe(
            Effect.provideService(HttpClient.HttpClient, client),
          );
        },
        { concurrency: 1 },
      );

      const scopes = Array.map(answers, ({ responseCookies }) => {
        const session = Cookies.get(responseCookies, "better-auth.session_token");

        return {
          present: Option.isSome(session),
          domain: Option.getOrNull(Option.map(session, ({ options }) => options?.domain ?? null)),
          hostOnly: Option.exists(session, ({ options }) => options?.domain === undefined),
        };
      });

      assert.deepStrictEqual(scopes, [
        { present: true, domain: null, hostOnly: true },
        { present: true, domain: "example.test", hostOnly: false },
        { present: true, domain: null, hostOnly: true },
        { present: false, domain: null, hostOnly: false },
      ]);
      assert.deepStrictEqual(
        Array.map(answers.slice(0, 2), ({ cookie }) => cookie),
        ["better-auth.session_token=synthetic", "better-auth.session_token=synthetic"],
      );
    }),
  );
});

describe("ready", () => {
  it.effect("fails with the last status once its retries are spent", () =>
    Effect.gen(function* () {
      const { served, request } = answering([503]);
      const waiting = yield* request.pipe(ready, Effect.flip, Effect.forkChild);

      yield* TestClock.adjust("30 seconds");
      const error = yield* Fiber.join(waiting);

      assert.instanceOf(error, FixtureNotReady);
      assert.deepStrictEqual(
        { tag: error._tag, status: error.status, requests: served.requests },
        {
          tag: "FixtureNotReady",
          status: 503,
          requests: 31,
        },
      );
    }),
  );

  it.effect("returns the first answer that is not a server error", () =>
    Effect.gen(function* () {
      const { served, request } = answering([503, 502, 204]);
      const waiting = yield* request.pipe(ready, Effect.forkChild);

      yield* TestClock.adjust("2 seconds");
      const answer = yield* Fiber.join(waiting);

      assert.deepStrictEqual(
        { status: answer.status, text: answer.text, requests: served.requests },
        {
          status: 204,
          text: "status 204",
          requests: 3,
        },
      );
    }),
  );
});

describe("registered", () => {
  it.effect("retries the registry's not-found answer and returns the Worker's own 503", () =>
    Effect.gen(function* () {
      const { served, request } = answeringTexts([
        [503, notFound],
        [503, notFound],
        [503, '{"_tag":"BackofficeUnavailable"}'],
      ]);

      const waiting = yield* request.pipe(registered, Effect.forkChild);

      yield* TestClock.adjust("2 seconds");
      const answer = yield* Fiber.join(waiting);

      assert.deepStrictEqual(
        { status: answer.status, text: answer.text, requests: served.requests },
        { status: 503, text: '{"_tag":"BackofficeUnavailable"}', requests: 3 },
      );
    }),
  );

  it.effect("returns at once a 503 whose body only resembles the registry's message", () =>
    Effect.gen(function* () {
      const { served, request } = answeringTexts([[503, `${notFound} Retry later.`]]);
      const answer = yield* registered(request);

      assert.deepStrictEqual(
        { status: answer.status, text: answer.text, requests: served.requests },
        { status: 503, text: `${notFound} Retry later.`, requests: 1 },
      );
    }),
  );

  it.effect("fails with the last answer after 30 tries", () =>
    Effect.gen(function* () {
      const { served, request } = answeringTexts([[503, notFound]]);
      const waiting = yield* request.pipe(registered, Effect.flip, Effect.forkChild);

      yield* TestClock.adjust("60 seconds");
      const error = yield* Fiber.join(waiting);

      assert.instanceOf(error, WorkerNotRegistered);
      assert.deepStrictEqual(
        { tag: error._tag, status: error.status, text: error.text, requests: served.requests },
        { tag: "WorkerNotRegistered", status: 503, text: notFound, requests: 30 },
      );
    }),
  );
});
