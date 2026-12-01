import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as Tracer from "effect/Tracer";

import { describe, expect, it } from "@effect/vitest";

import { ControlFailed, getJson } from "../domain-placement/Probe.ts";

const SECRET = "e2-capability-0123456789abcdef";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const encodeSpans = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Unknown, {
    replacer: (_key, value) => (Predicate.isBigInt(value) ? globalThis.String(value) : value),
  }),
);

describe("control reads", () => {
  it.effect("a failed control read carries the route, never the capability or the URL", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        getJson("http://127.0.0.1:9", "/control/observations", Schema.Array(Schema.String), Redacted.make(SECRET), 0),
      );

      expect(Exit.isFailure(exit)).toBe(true);

      const rendered = yield* Exit.match(exit, {
        onSuccess: () => Effect.succeed<ReadonlyArray<string>>([]),
        onFailure: (cause) =>
          cause.pipe(
            Cause.squash,
            encodeJson,
            Effect.map((squashed) => [Cause.pretty(cause), squashed]),
          ),
      });

      expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toEqual(
        ControlFailed.make({ route: "/control/observations", status: null }),
      );
      expect(rendered).toHaveLength(2);
      expect(
        Array.filter(rendered, (text) => String.includes(SECRET)(text) || String.includes("127.0.0.1")(text)),
      ).toEqual([]);
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test is the entry point that chooses the real fetch client.
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  );
});

type Server = Parameters<typeof HttpClient.make>[0];

const reply =
  (status: number, body: string): Server =>
  (request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status })));

const brokenTransport: Server = (request) =>
  Effect.fail(
    new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({ request, cause: new Error("private-transport-e2") }),
    }),
  );

describe("control retained telemetry", () => {
  for (const [label, server, succeeds] of [
    ["transport failure", brokenTransport, false],
    ["status refusal", reply(503, "private-body-e2"), false],
    ["invalid body", reply(200, "private-body-e2"), false],
    ["successful observation", reply(200, '["native-id"]'), true],
  ] as const) {
    it.effect(`keeps capabilities out of retained statuses after ${label}`, () =>
      Effect.gen(function* () {
        const spans: globalThis.Array<Tracer.NativeSpan> = [];

        const tracer = Tracer.make({
          span(options) {
            const span = new Tracer.NativeSpan(options);
            spans.push(span);

            return span;
          },
        });

        const client = HttpClient.make(server);

        const exit = yield* getJson(
          "https://synthetic.example",
          "/control/observations",
          Schema.Array(Schema.String),
          Redacted.make(SECRET),
          0,
        ).pipe(
          Effect.exit,
          Effect.provideService(HttpClient.HttpClient, client),
          Effect.provideService(HttpClient.TracerHeaderFilter, () => true),
          Effect.provideService(Tracer.Tracer, tracer),
        );

        expect(Exit.isSuccess(exit)).toBe(succeeds);

        const serialized = yield* encodeSpans(
          Array.map(spans, ({ name, attributes, status }) => ({
            name,
            attributes: Record.fromEntries(attributes),
            status,
          })),
        );

        for (const canary of [SECRET, "private-transport-e2", "private-body-e2"]) {
          expect(serialized).not.toContain(canary);
        }

        if (succeeds) {
          expect(exit).toEqual(Exit.succeed(["native-id"]));

          const normal = yield* client
            .get("https://ordinary.example/health")
            .pipe(Effect.provideService(Tracer.Tracer, tracer));

          expect(normal.status).toBe(200);
          expect(Array.filter(spans, ({ name }) => name === "GET")).toHaveLength(1);
        }
      }),
    );
  }
});
