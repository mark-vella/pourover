import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as String from "effect/String";

import * as Domain from "@alchemy.run/domain";
import { describe, expect, it } from "@effect/vitest";

import { makeClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

import { maxRequestBytes, withRequestBounds } from "../../src/onboarding/RequestBounds.ts";

const utf8 = new TextEncoder();

const byteLength = (text: string) => utf8.encode(text).length;

const echo = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const text = yield* request.text;

  return HttpServerResponse.text(text, { status: request.method === "POST" ? 200 : 204 });
}).pipe(Effect.orDie);

const serve = (request: Request) =>
  withRequestBounds(echo).pipe(
    Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(request)),
    Effect.map(HttpServerResponse.toWeb),
    Effect.flatMap((response) =>
      Effect.promise(() => response.text()).pipe(Effect.map((body) => ({ status: response.status, body }))),
    ),
  );

const post = (body: string | undefined, contentType: string | undefined) =>
  serve(
    new Request("https://onboarding.internal/api/onboarding/client", {
      method: "POST",
      headers: contentType === undefined ? {} : { "content-type": contentType },
      body: body ?? null,
    }),
  );

describe("withRequestBounds", () => {
  it.effect.each([
    {
      name: "a body of exactly the budget passes unchanged",
      body: String.repeat(maxRequestBytes)("a"),
      contentType: "application/x-ndjson",
      answer: { status: 200, body: String.repeat(maxRequestBytes)("a") },
    },
    {
      name: "the NDJSON type with parameters passes",
      body: "{}\n",
      contentType: "Application/X-NDJSON; charset=utf-8",
      answer: { status: 200, body: "{}\n" },
    },
    {
      name: "one byte over the budget is 413",
      body: String.repeat(maxRequestBytes + 1)("a"),
      contentType: "application/x-ndjson",
      answer: { status: 413, body: "" },
    },
    {
      name: "a budget of characters that are two bytes each is 413",
      body: String.repeat(maxRequestBytes / 2 + 1)("é"),
      contentType: "application/x-ndjson",
      answer: { status: 413, body: "" },
    },
    { name: "JSON is 415", body: "{}", contentType: "application/json", answer: { status: 415, body: "" } },
    { name: "no content type is 415", body: "{}\n", contentType: undefined, answer: { status: 415, body: "" } },
    { name: "no body is 400", body: undefined, contentType: "application/x-ndjson", answer: { status: 400, body: "" } },
    { name: "an empty body is 400", body: "", contentType: "application/x-ndjson", answer: { status: 400, body: "" } },
  ])("$name", ({ body, contentType, answer }) =>
    Effect.gen(function* () {
      const answered = yield* post(body, contentType);

      expect(answered).toStrictEqual(answer);
    }),
  );

  it.effect("leaves a GET, such as a live read's WebSocket upgrade, to the app", () =>
    Effect.gen(function* () {
      const answered = yield* serve(
        new Request("https://onboarding.internal/api/onboarding/client?live=%7B%7D", {
          headers: { upgrade: "websocket" },
        }),
      );

      expect(answered).toStrictEqual({ status: 204, body: "" });
    }),
  );
});

const betterAuthUserId = UserId.make(String.repeat(4)("Ab3dE6gH"));

const widestNames = [String.repeat(64)("😀"), String.repeat(64)("\u0001"), String.repeat(64)('"')];

it.effect("passes the largest SaveProfile the client sends unchanged, with at least half the budget to spare", () =>
  Effect.gen(function* () {
    const sent: globalThis.Array<string> = [];
    const received: globalThis.Array<string> = [];

    const recording = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const text = yield* request.text;

      received.push(text);

      return HttpServerResponse.empty();
    }).pipe(Effect.orDie);

    const throughBounds = HttpClient.make((request) =>
      Effect.gen(function* () {
        const asServer = HttpServerRequest.fromClientRequest(request);
        const text = yield* Effect.orDie(asServer.text);

        sent.push(text);

        const response = yield* withRequestBounds(recording).pipe(
          Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromClientRequest(request)),
        );

        return HttpClientResponse.fromWeb(request, HttpServerResponse.toWeb(response));
      }),
    );

    const client = yield* Layer.build(
      Domain.protocolHttp("https://app.example/api/onboarding/client").pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, throughBounds)),
      ),
    ).pipe(Effect.flatMap((protocol) => Effect.provideContext(ClientOnboardingApi.client, protocol)));

    yield* Effect.forEach(
      widestNames,
      (displayName) =>
        Effect.gen(function* () {
          const commandId = yield* makeClientCommandId(betterAuthUserId);

          yield* client
            .SaveProfile({ userId: betterAuthUserId, profile: { displayName, countryCode: "MT" } }, { commandId })
            .pipe(Effect.withSpan("SaveProfile"), Effect.exit);
        }),
      { concurrency: 1 },
    );

    const sizes = Array.map(sent, byteLength);

    expect({
      received,
      traced: Array.every(sent, String.includes('"traceId"')),
      halfBudget: Array.every(sizes, (size) => size * 2 <= maxRequestBytes),
    }).toStrictEqual({ received: sent, traced: true, halfBudget: true });
    expect(sent).toHaveLength(3);
  }).pipe(Effect.scoped),
);
