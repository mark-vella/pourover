import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Tracer from "effect/Tracer";

import { Credentials } from "@distilled.cloud/planetscale/Credentials";
import * as Retry from "@distilled.cloud/planetscale/Retry";
import { describe, expect, it } from "@effect/vitest";

import { InventoryFailed } from "../auth-hyperdrive-rotation/Inventory.ts";
import { fixtureDatabases } from "../fixtureDatabases.ts";
import { recordingTracer, spansNamed } from "./auth-hyperdrive-rotation/ScriptedPg.ts";
import { retains } from "./retains.ts";

const tokenCanary = "listing-token-canary-5d3e";

const codeCanary = "listing-code-canary-0b7a";

const messageCanary = "listing-message-canary-9e21";

const socketCanary = "listing-socket-canary-46f8";

const credentialCanary = "listing-credential-canary-c13d";

const neighborCanary = "listing-neighbor-canary-2f90";

const canaries = [tokenCanary, codeCanary, messageCanary, socketCanary, credentialCanary];

const prefix = "pvserving";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const page = (names: ReadonlyArray<string>, totalCount = names.length) => ({
  type: "list",
  current_page: 1,
  per_page: 100,
  next_page: null,
  next_page_url: null,
  prev_page: null,
  prev_page_url: null,
  total_count: totalCount,
  total_pages: totalCount === 0 ? 0 : 1,
  data: Array.map(names, (name) => ({ id: `db-${name}`, name })),
});

type Mode =
  | "complete page"
  | "counted empty page"
  | "transport failure"
  | "foreign status"
  | "forbidden"
  | "unreadable body"
  | "credentials defect";

const failed = (status: number | null, phase: InventoryFailed["phase"]) =>
  InventoryFailed.make({ operation: "list PlanetScale databases", status, phase });

const expected: Record<Exclude<Mode, "complete page">, InventoryFailed> = {
  "counted empty page": failed(200, "pagination"),
  "transport failure": failed(null, "transport"),
  "foreign status": failed(418, "status"),
  forbidden: failed(403, "status"),
  "unreadable body": failed(200, "body"),
  "credentials defect": failed(null, "credentials"),
};

const observe = Effect.fnUntraced(function* (mode: Mode) {
  const { spans, tracer } = recordingTracer();
  const requests = yield* Ref.make(0);

  const client = HttpClient.make((request) =>
    Effect.gen(function* () {
      yield* Ref.update(requests, (count) => count + 1);

      const answer = (body: Schema.Json, status = 200) =>
        encodeJson(body).pipe(
          Effect.orDie,
          Effect.map((text) => HttpClientResponse.fromWeb(request, new Response(text, { status }))),
        );

      switch (mode) {
        case "complete page":
          return yield* answer(page([`${prefix}-db-g2serve`, "legacy-pvserving-archive"]));
        case "counted empty page":
          return yield* answer(page([], 1));
        case "transport failure":
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, cause: new Error(socketCanary) }),
          });
        case "foreign status":
          return yield* answer({ code: codeCanary, message: messageCanary }, 418);
        case "forbidden":
          return yield* answer({ code: codeCanary, message: messageCanary }, 403);
        case "unreadable body":
          return HttpClientResponse.fromWeb(
            request,
            new Response(
              new ReadableStream({
                pull: (controller) => controller.error(new Error(socketCanary)),
              }),
            ),
          );
        default:
          return yield* answer(page([]));
      }
    }),
  );

  const exit = yield* fixtureDatabases("synthetic-org", prefix).pipe(
    Effect.withSpan("listing.owner"),
    Retry.none,
    Effect.exit,
    Effect.provideService(
      Credentials,
      mode === "credentials defect"
        ? Effect.die(new Error(credentialCanary))
        : Effect.succeed({
            type: "oauth" as const,
            accessToken: Redacted.make(tokenCanary),
            organization: "synthetic-org",
            apiBaseUrl: "https://planetscale.example/v1",
          }),
    ),
    Effect.provideService(HttpClient.HttpClient, client),
    Effect.provideService(HttpClient.TracerHeaderFilter, () => true),
    Effect.provideService(Tracer.Tracer, tracer),
  );

  const neighbor = HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response("{}"))),
  );

  const ordinary = yield* neighbor
    .get(`https://ordinary.example/${neighborCanary}`)
    .pipe(Effect.provideService(Tracer.Tracer, tracer));

  const sent = yield* Ref.get(requests);

  return { exit, spans, sent, neighbor: ordinary.status };
});

const expectNothingPrivateRetained = (observed: Effect.Success<ReturnType<typeof observe>>) => {
  for (const canary of canaries) {
    expect(retains(observed.exit, canary)).toBe(false);
    expect(retains(observed.spans, canary)).toBe(false);
  }

  expect(
    Function.pipe(
      observed.spans,
      Array.filter(({ name }) => name === "GET"),
      Array.map(({ attributes }) => attributes.get("url.full")),
    ),
  ).toEqual([`https://ordinary.example/${neighborCanary}`]);
  expect(observed.neighbor).toBe(200);
  expect(retains(observed.spans, neighborCanary)).toBe(true);
};

describe("the shared PlanetScale database reader keeps the credential and foreign answers out of what it retains", () => {
  it("the heap walk finds the token in an authenticated request held by a transport failure", () => {
    const request = HttpClientRequest.get("https://planetscale.example/v1").pipe(
      HttpClientRequest.bearerToken(tokenCanary),
    );

    expect(retains(new HttpClientError.TransportError({ request }), tokenCanary)).toBe(true);
  });

  it.effect("a complete page names only the prefixed databases and leaves no request in a span", () =>
    Effect.gen(function* () {
      const observed = yield* observe("complete page");

      expect(observed.exit).toStrictEqual(Exit.succeed([`${prefix}-db-g2serve`]));
      expect(Array.map(spansNamed(observed.spans, "listing.owner"), ({ ended }) => ended)).toEqual(["succeeded"]);
      expect(observed.sent).toBe(1);
      expectNothingPrivateRetained(observed);
    }),
  );

  for (const mode of [
    "counted empty page",
    "transport failure",
    "foreign status",
    "forbidden",
    "unreadable body",
    "credentials defect",
  ] as const) {
    it.effect(`${mode} fails with the operation, status and phase only`, () =>
      Effect.gen(function* () {
        const observed = yield* observe(mode);
        const failure = expected[mode];

        expect(Exit.isFailure(observed.exit)).toBe(true);

        if (Exit.isFailure(observed.exit)) {
          expect(Cause.squash(observed.exit.cause)).toStrictEqual(failure);
          // @distilled.cloud/core 1.0.0-rc.18 fails a body read with its HttpClientError.
          expect(Array.some(observed.exit.cause.reasons, Cause.isDieReason)).toBe(mode === "credentials defect");
        }

        expect(Array.map(spansNamed(observed.spans, "listing.owner"), ({ ended }) => ended)).toEqual([
          { failed: failure },
        ]);
        expect(observed.sent).toBe(mode === "credentials defect" ? 0 : 1);
        expectNothingPrivateRetained(observed);
      }),
    );
  }

  it.effect("an interrupted listing stays interrupted", () =>
    Effect.gen(function* () {
      const started = yield* Ref.make(false);

      const client = HttpClient.make(() => Ref.set(started, true).pipe(Effect.andThen(Effect.never)));

      const fiber = yield* fixtureDatabases("synthetic-org", prefix).pipe(
        Retry.none,
        Effect.provideService(
          Credentials,
          Effect.succeed({
            type: "oauth" as const,
            accessToken: Redacted.make(tokenCanary),
            organization: "synthetic-org",
            apiBaseUrl: "https://planetscale.example/v1",
          }),
        ),
        Effect.provideService(HttpClient.HttpClient, client),
        Effect.forkChild,
      );

      yield* Effect.yieldNow;
      yield* Effect.yieldNow;

      const sent = yield* Ref.get(started);
      const exit = yield* Fiber.interrupt(fiber).pipe(Effect.andThen(Fiber.await(fiber)));

      expect(sent).toBe(true);
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
      expect(retains(exit, tokenCanary)).toBe(false);
    }),
  );
  it.effect("an interruption inside the request stays an interruption", () =>
    Effect.gen(function* () {
      const exit = yield* fixtureDatabases("synthetic-org", prefix).pipe(
        Retry.none,
        Effect.exit,
        Effect.provideService(
          Credentials,
          Effect.succeed({
            type: "oauth" as const,
            accessToken: Redacted.make(tokenCanary),
            organization: "synthetic-org",
            apiBaseUrl: "https://planetscale.example/v1",
          }),
        ),
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make(() => Effect.interrupt),
        ),
      );

      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
      expect(retains(exit, tokenCanary)).toBe(false);
    }),
  );
});
