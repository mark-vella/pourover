// @vitest-environment node
import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as TestClock from "effect/testing/TestClock";

import { describe, expect, it } from "@effect/vitest";

import {
  BackofficeForbidden,
  BackofficeUnauthorized,
  BackofficeUnavailable,
  EmployeeAlreadyExists,
  EmployeeCreationUnavailable,
  EmployeeInputInvalid,
} from "@pourover/auth/BackofficeRpcs";

import { BackofficeSession } from "./BackofficeSession.ts";

type Answer = { readonly status: number; readonly body: string };

type Sent = { readonly method: string; readonly url: string; readonly body: Option.Option<unknown> };

const ORIGIN = "https://backoffice.test";

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const bodyOf = ({ body }: HttpClientRequest.HttpClientRequest) =>
  Predicate.isTagged(body, "Uint8Array") ? decodeJson(new TextDecoder().decode(body.body)) : Option.none();

const sessionOver = (http: HttpClient.HttpClient) =>
  Layer.build(BackofficeSession.layerAt(ORIGIN).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, http)))).pipe(
    Effect.map((context) => Context.get(context, BackofficeSession)),
  );

// oxlint-disable-next-line effecttsgo/global-json -- builds rows of the it.each tables below, which Vitest reads synchronously when it collects the file, before any Effect runs
const json = (status: number, body: Schema.Json): Answer => ({ status, body: JSON.stringify(body) });

const encodeError = <A, I extends Schema.Json>(schema: Schema.Codec<A, I>, error: A) =>
  // oxlint-disable-next-line effecttsgo/schema-sync -- encodes the error literals of the failure table below once, at module load, for the synchronous it.each tables
  Schema.encodeSync(Schema.toCodecJson(schema))(error);

const failure = {
  unauthorized: encodeError(BackofficeUnauthorized, BackofficeUnauthorized.make({})),
  forbidden: encodeError(BackofficeForbidden, BackofficeForbidden.make({})),
  unavailable: encodeError(BackofficeUnavailable, BackofficeUnavailable.make({})),
  existing: encodeError(EmployeeAlreadyExists, EmployeeAlreadyExists.make({ userId: "u-existing" })),
  invalid: encodeError(EmployeeInputInvalid, EmployeeInputInvalid.make({})),
  uncertain: encodeError(EmployeeCreationUnavailable, EmployeeCreationUnavailable.make({})),
};

const empty = (status: number): Answer => ({ status, body: "" });

const serve = Effect.fnUntraced(function* (answers: Record<string, Answer>) {
  const sent = yield* Ref.make<ReadonlyArray<Sent>>([]);

  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      const path = String.replace(ORIGIN, "")(request.url);

      yield* Ref.update(sent, (all) => [...all, { method: request.method, url: path, body: bodyOf(request) }]);

      const answer = answers[`${request.method} ${path}`] ?? empty(404);

      return HttpClientResponse.fromWeb(
        request,
        new Response(answer.body === "" ? null : answer.body, {
          status: answer.status,
          headers: answer.body === "" ? {} : { "content-type": "application/json" },
        }),
      );
    }),
  );

  const session = yield* sessionOver(http);

  return { session, sent: Ref.get(sent) };
});

const unreachable = sessionOver(
  HttpClient.make((request) =>
    Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request }) })),
  ),
);

const owner = { userId: "u-owner", email: "owner@example.test" };

const account = {
  userId: "u-ada",
  name: "Ada Lovelace",
  email: "ada@example.test",
  role: "client",
  emailVerified: false,
  status: "created",
};

const CREATE = "POST /api/backoffice/employees";

const ME = "GET /api/backoffice/me";

type BackofficeSessionError =
  | BackofficeUnauthorized
  | BackofficeForbidden
  | BackofficeUnavailable
  | EmployeeAlreadyExists
  | EmployeeInputInvalid
  | EmployeeCreationUnavailable;

const outcomeOf = <A, E extends BackofficeSessionError>(effect: Effect.Effect<A, E>) =>
  effect.pipe(
    Effect.map((value) => ({ ok: value }) as const),
    Effect.catch((error) => Effect.succeed({ failed: error._tag, error } as const)),
  );

describe("BackofficeSession.identity", () => {
  it.effect("reads the owner from the gateway on every call", () =>
    Effect.gen(function* () {
      const { session, sent } = yield* serve({ [ME]: json(200, owner) });

      const first = yield* session.identity;
      const second = yield* session.identity;
      const requests = yield* sent;

      expect({ first, second, requests: Array.map(requests, ({ method, url }) => `${method} ${url}`) }).toStrictEqual({
        first: owner,
        second: owner,
        requests: [ME, ME],
      });
    }),
  );

  it.effect.each([
    [json(401, failure.unauthorized), "BackofficeUnauthorized"],
    [json(403, failure.forbidden), "BackofficeForbidden"],
    [json(503, failure.unavailable), "BackofficeUnavailable"],
    [empty(500), "BackofficeUnavailable"],
    [json(200, { userId: "", email: "owner@example.test" }), "BackofficeUnavailable"],
    [{ status: 200, body: "<html>" }, "BackofficeUnavailable"],
  ] as const)("maps %j to %s", ([answer, failed]) =>
    Effect.gen(function* () {
      const { session } = yield* serve({ [ME]: answer });
      const outcome = yield* outcomeOf(session.identity);

      expect(outcome).toMatchObject({ failed });
    }),
  );

  it.effect("an unreachable gateway is unavailable", () =>
    Effect.gen(function* () {
      const session = yield* unreachable;
      const outcome = yield* outcomeOf(session.identity);

      expect(outcome).toMatchObject({ failed: "BackofficeUnavailable" });
    }),
  );
});

describe("BackofficeSession.createEmployee", () => {
  it.effect("sends only the trimmed name and the normalized email, and returns the new account", () =>
    Effect.gen(function* () {
      const { session, sent } = yield* serve({ [CREATE]: json(201, account) });

      const created = yield* session.createEmployee({ name: "  Ada Lovelace ", email: " Ada@Example.TEST " });
      const requests = yield* sent;

      expect({ created, body: Array.map(requests, ({ body }) => Option.getOrUndefined(body)) }).toStrictEqual({
        created: account,
        body: [{ name: "Ada Lovelace", email: "ada@example.test" }],
      });
    }),
  );

  it.effect.each([
    [json(409, failure.existing), "EmployeeAlreadyExists"],
    [empty(400), "EmployeeInputInvalid"],
    [json(400, failure.invalid), "EmployeeInputInvalid"],
    [json(401, failure.unauthorized), "BackofficeUnauthorized"],
    [json(403, failure.forbidden), "BackofficeForbidden"],
    [json(503, failure.uncertain), "EmployeeCreationUnavailable"],
    [json(503, failure.unavailable), "EmployeeCreationUnavailable"],
    [empty(500), "EmployeeCreationUnavailable"],
    [empty(502), "EmployeeCreationUnavailable"],
    [{ status: 201, body: "{" }, "EmployeeCreationUnavailable"],
  ] as const)("maps %j to %s", ([answer, failed]) =>
    Effect.gen(function* () {
      const { session } = yield* serve({ [CREATE]: answer });
      const outcome = yield* outcomeOf(session.createEmployee({ name: "Ada", email: "ada@example.test" }));

      expect(outcome).toMatchObject({ failed });
    }),
  );

  it.effect("a duplicate carries the existing account's id", () =>
    Effect.gen(function* () {
      const { session } = yield* serve({ [CREATE]: json(409, failure.existing) });
      const outcome = yield* outcomeOf(session.createEmployee({ name: "Ada", email: "ada@example.test" }));

      expect(outcome).toMatchObject({ failed: "EmployeeAlreadyExists", error: { userId: "u-existing" } });
    }),
  );

  it.effect.each([
    ["", "ada@example.test"],
    [String.repeat(65)("x"), "ada@example.test"],
    ["Ada", "not-an-email"],
    ["Ada", `${String.repeat(250)("a")}@x.test`],
  ] as const)("rejects name %j with email %j without a request", ([name, email]) =>
    Effect.gen(function* () {
      const { session, sent } = yield* serve({ [CREATE]: json(201, account) });
      const outcome = yield* outcomeOf(session.createEmployee({ name, email }));
      const requests = yield* sent;

      expect({ outcome, requests }).toMatchObject({ outcome: { failed: "EmployeeInputInvalid" }, requests: [] });
    }),
  );

  it.effect("a lost connection leaves the write uncertain", () =>
    Effect.gen(function* () {
      const session = yield* unreachable;
      const outcome = yield* outcomeOf(session.createEmployee({ name: "Ada", email: "ada@example.test" }));

      expect(outcome).toMatchObject({ failed: "EmployeeCreationUnavailable" });
    }),
  );

  it.effect("a reply that never comes is uncertain after 20 seconds", () =>
    Effect.gen(function* () {
      const session = yield* sessionOver(HttpClient.make(() => Effect.never));

      const fiber = yield* outcomeOf(session.createEmployee({ name: "Ada", email: "ada@example.test" })).pipe(
        Effect.forkChild,
      );

      yield* TestClock.adjust("19 seconds");

      const early = fiber.pollUnsafe();

      yield* TestClock.adjust("1 second");
      const outcome = yield* Fiber.join(fiber);

      expect({ early, outcome }).toMatchObject({
        early: undefined,
        outcome: { failed: "EmployeeCreationUnavailable" },
      });
    }),
  );
});

describe("BackofficeSession login", () => {
  it.effect("asks for a magic link that returns to this origin", () =>
    Effect.gen(function* () {
      const { session, sent } = yield* serve({ "POST /api/auth/sign-in/magic-link": json(200, { status: true }) });

      yield* session.sendMagicLink({ email: "owner@example.test" });
      const requests = yield* sent;

      expect(Array.map(requests, ({ url, body }) => ({ url, body: Option.getOrUndefined(body) }))).toStrictEqual([
        {
          url: "/api/auth/sign-in/magic-link",
          body: { email: "owner@example.test", callbackURL: "https://backoffice.test/" },
        },
      ]);
    }),
  );

  it.effect.each([
    [401, "BackofficeForbidden"],
    [403, "BackofficeForbidden"],
    [503, "BackofficeUnavailable"],
    [500, "BackofficeUnavailable"],
  ] as const)("a magic link answered %d fails with %s", ([status, failed]) =>
    Effect.gen(function* () {
      const { session } = yield* serve({ "POST /api/auth/sign-in/magic-link": empty(status) });
      const outcome = yield* outcomeOf(session.sendMagicLink({ email: "owner@example.test" }));

      expect(outcome).toMatchObject({ failed });
    }),
  );

  it.effect("signs out through the auth path and fails unless it is confirmed", () =>
    Effect.gen(function* () {
      const confirmed = yield* serve({ "POST /api/auth/sign-out": json(200, { success: true }) });
      const refused = yield* serve({ "POST /api/auth/sign-out": empty(503) });

      const ok = yield* outcomeOf(confirmed.session.signOut);
      const failed = yield* outcomeOf(refused.session.signOut);

      expect({ ok, failed }).toMatchObject({ ok: { ok: undefined }, failed: { failed: "BackofficeUnavailable" } });
    }),
  );
});
