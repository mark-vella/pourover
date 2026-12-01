import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as String from "effect/String";
import * as Tracer from "effect/Tracer";

import { expect, it } from "@effect/vitest";

import { RedactedQueryNames } from "../src/RedactedQueryNames.ts";

/** Serves every request through a server span with `RedactedQueryNames` registered, as each Worker's init does. */
const recordingServer = Effect.gen(function* () {
  const runtime: Alchemy.BaseRuntimeContext = {
    Type: "Cloudflare.Worker",
    id: "Api",
    env: {},
    get: () => Effect.die("the registration reads no runtime value"),
    set: (id) => Effect.succeed(id),
  };

  yield* Layer.build(RedactedQueryNames.pipe(Layer.provide(Layer.succeed(Alchemy.RuntimeContext, runtime))));
  const scope = yield* Effect.scope;
  const event = yield* Alchemy.Telemetry.buildEventTelemetry(Context.empty(), scope, runtime.telemetry, Layer.empty);
  const spans: globalThis.Array<Tracer.Span> = [];

  const recording = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);

      return span;
    },
  });

  const handle = HttpEffect.toWebHandlerWith(Context.add(event, Tracer.Tracer, recording))(
    Effect.succeed(HttpServerResponse.text("ok")),
  );

  const serve = (request: Request) => Effect.promise(() => handle(request).then((response) => response.text()));

  return { serve, spans };
});

it.effect("an event's server span keeps no token or signature from the request's query", () =>
  Effect.gen(function* () {
    const { serve, spans } = yield* recordingServer;

    const body = yield* serve(
      new Request("https://app.example/api/auth/verify-email?token=secret&sig=signed&callbackURL=%2Fonboarding", {
        headers: { host: "app.example" },
      }),
    );

    expect({
      body,
      spans: Array.map(spans, (span) => ({
        kind: span.kind,
        full: span.attributes.get("url.full"),
        query: span.attributes.get("url.query"),
      })),
    }).toStrictEqual({
      body: "ok",
      spans: [
        {
          kind: "server",
          full: "https://app.example/api/auth/verify-email?token=REDACTED&sig=REDACTED&callbackURL=%2Fonboarding",
          query: "token=REDACTED&sig=REDACTED&callbackURL=%2Fonboarding",
        },
      ],
    });
  }).pipe(Effect.scoped),
);

it.effect("a reset token, in the page's query, a request body or a Referer, reaches no server span attribute", () =>
  Effect.gen(function* () {
    const token = "Rk8sWz4yHb6nJc1fGd5aEu0q";
    const { serve, spans } = yield* recordingServer;

    // The mailed link, if a Worker ever served it; the POST the page sends, with the token in its body; and any
    // request sent with the page's full address as its Referer.
    yield* serve(
      new Request(`https://app.example/reset-password?token=${token}`, { headers: { host: "app.example" } }),
    );

    yield* serve(
      new Request("https://app.example/api/auth/reset-password", {
        method: "POST",
        headers: {
          host: "app.example",
          "content-type": "application/json",
          referer: `https://app.example/reset-password?token=${token}`,
        },
        body: `{"token":"${token}","newPassword":"staple tram ladder"}`,
      }),
    );

    const attributes = Array.flatMap(spans, (span) => Array.fromIterable(span.attributes));

    expect({
      paths: Array.map(spans, (span) => [span.attributes.get("url.path"), span.attributes.get("url.full")]),
      holdingToken: Array.filter(attributes, ([, value]) => Predicate.isString(value) && String.includes(token)(value)),
    }).toStrictEqual({
      paths: [
        ["/reset-password", "https://app.example/reset-password?token=REDACTED"],
        ["/api/auth/reset-password", "https://app.example/api/auth/reset-password"],
      ],
      holdingToken: [],
    });
  }).pipe(Effect.scoped),
);
