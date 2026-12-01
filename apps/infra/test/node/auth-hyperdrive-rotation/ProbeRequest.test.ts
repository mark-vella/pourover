import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Logger from "effect/Logger";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Tracer from "effect/Tracer";

import { assert, describe, expect, it } from "@effect/vitest";

import { ProbeRequestFailed, probeAt } from "../../auth-hyperdrive-rotation/ProbeRequest.ts";
import { recordingTracer, spansNamed } from "./ScriptedPg.ts";

const encodeJsonWithBigInts = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Unknown, {
    replacer: (_key, value) => (Predicate.isBigInt(value) ? value.toString() : value),
  }),
);

const capabilityCanary = "capability-canary-0b7e";

const cookieCanary = "cookie-canary-4a19";

const linkCanary = "https://probe.example/api/auth/magic-link/verify?token=link-canary-c3d8";

const transportCanary = "transport-canary-e620";

const canaries = [capabilityCanary, cookieCanary, linkCanary, "link-canary-c3d8", transportCanary];

type Server = Parameters<typeof HttpClient.make>[0];

const respond =
  (status: number, body: string): Server =>
  (request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status })));

const refuse: Server = (request) =>
  Effect.fail(
    new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({ request, cause: new Error(`socket closed ${transportCanary}`) }),
    }),
  );

const observe = Effect.fnUntraced(function* (server: Server) {
  const { spans, tracer } = recordingTracer();
  const logs: globalThis.Array<unknown> = [];
  const logger = Logger.make(({ message }) => logs.push(message));

  const exit = yield* probeAt(
    "https://probe.example",
    Redacted.make(capabilityCanary),
    "/auth/link?email=g2a-a-run@example.com",
    `better-auth.session_token=${cookieCanary}`,
  ).pipe(
    Effect.exit,
    Effect.provideService(HttpClient.HttpClient, HttpClient.make(server)),
    Effect.provideService(HttpClient.TracerHeaderFilter, () => true),
    Effect.provideService(Tracer.Tracer, tracer),
    Effect.provideService(References.CurrentLoggers, new Set([logger])),
  );

  const serialized = yield* encodeJsonWithBigInts({
    failure: Exit.isFailure(exit) ? exit : null,
    logs,
    spans: Array.map(spans, ({ name, attributes, status }) => ({
      name,
      attributes: Record.fromEntries(attributes),
      status,
    })),
  });

  return { exit, serialized, spans };
});

describe("rotation fixture probe requests", () => {
  for (const [name, server, failure] of [
    ["a transport failure", refuse, { status: null, phase: "transport" }],
    ["a refused request", respond(404, linkCanary), { status: 404, phase: "status" }],
    ["an unparsable body", respond(200, `{"url":"${linkCanary}"`), { status: 200, phase: "body" }],
  ] as const) {
    it.effect(`fails ${name} with safe fields only`, () =>
      Effect.gen(function* () {
        const { exit, serialized } = yield* observe(server);

        // oxlint-disable-next-line effecttsgo/missed-pipeable-opportunity -- `exit.pipe(Exit.isFailure, assert)` drops the assertion signature that narrows `exit` for the `.cause` read below.
        assert(Exit.isFailure(exit));
        expect(Cause.squash(exit.cause)).toStrictEqual(ProbeRequestFailed.make({ path: "/auth/link", ...failure }));

        for (const canary of canaries) {
          expect(serialized).not.toContain(canary);
        }
      }),
    );
  }

  it.effect("returns successful private data while retained telemetry remains redacted", () =>
    Effect.gen(function* () {
      const { exit, spans, serialized } = yield* observe(respond(200, `{"kind":"magic-link","url":"${linkCanary}"}`));

      expect(exit).toStrictEqual(Exit.succeed({ kind: "magic-link", url: linkCanary }));
      expect(spansNamed(spans, "Rotation.probe")).toStrictEqual([{ attributes: {}, ended: "succeeded" }]);

      for (const canary of canaries) {
        expect(serialized).not.toContain(canary);
      }
    }),
  );

  it.effect("keeps tracing for an unrelated HTTP request after the protected probe", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recordingTracer();
      const client = HttpClient.make(respond(200, "{}"));

      yield* probeAt("https://probe.example", Redacted.make(capabilityCanary), "/health").pipe(
        Effect.provideService(HttpClient.HttpClient, client),
        Effect.provideService(Tracer.Tracer, tracer),
      );

      const normal = yield* client
        .get("https://ordinary.example/health")
        .pipe(Effect.provideService(Tracer.Tracer, tracer));

      expect(normal.status).toBe(200);
      expect(Array.filter(spans, ({ name }) => name === "GET")).toHaveLength(1);
      expect(spansNamed(spans, "Rotation.probe")).toStrictEqual([{ attributes: {}, ended: "succeeded" }]);
    }),
  );
});
