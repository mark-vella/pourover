import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Schema from "effect/Schema";

import { AccessKeyFixture } from "./binding.ts";

const Mode = Schema.Union([
  Schema.Struct({ mode: Schema.Literal("keys"), body: Schema.String }),
  Schema.Struct({ mode: Schema.Literal("status"), status: Schema.Finite }),
  Schema.Struct({ mode: Schema.Literal("redirect") }),
  Schema.Struct({ mode: Schema.Literal("stall-headers") }),
  Schema.Struct({ mode: Schema.Literal("stall-body") }),
  Schema.Struct({ mode: Schema.Literal("slow-keys"), body: Schema.String, millis: Schema.Finite }),
]);

type Mode = typeof Mode.Type;

const decodeMode = Schema.decodeUnknownEffect(Schema.fromJsonString(Mode));

// One isolate serves the whole test, so this module state is what every key fetch reads.
type FixtureState = { mode: Mode; fetches: number; aborted: number; cancelled: number };

const fixture: FixtureState = {
  mode: { mode: "status", status: 503 },
  fetches: 0,
  aborted: 0,
  cancelled: 0,
};

// Each stall keeps a timer pending (Effect.sleep holds one). A promise with nothing pending ended at once in workerd (measured), not at the
// verifier's deadline.
const STALL_MILLIS = 30_000;

const stallHeaders = (signal: AbortSignal) =>
  Effect.race(
    Effect.sleep(STALL_MILLIS).pipe(Effect.map(() => new Response(null, { status: 504 }))),
    Effect.callback<Response>((resume) => {
      signal.addEventListener("abort", () => {
        fixture.aborted += 1;
        resume(Effect.succeed(new Response(null, { status: 599 })));
      });
    }),
  );

const answer = (request: Request): Effect.Effect<Response> => {
  fixture.fetches += 1;
  const { mode } = fixture;

  switch (mode.mode) {
    case "keys":
      return Effect.succeed(new Response(mode.body, { status: 200, headers: [["content-type", "application/json"]] }));
    case "slow-keys":
      return Effect.sleep(mode.millis).pipe(Effect.map(() => new Response(mode.body, { status: 200 })));
    case "status":
      return Effect.succeed(new Response("unavailable", { status: mode.status }));
    case "redirect":
      return Effect.succeed(
        // A body the verifier must release: since beta.88 a bodiless answer reaches it with `body === null`, which
        // leaves nothing to cancel (measured).
        new Response("moved", { status: 302, headers: [["location", "https://attacker.example/certs"]] }),
      );
    case "stall-headers":
      return stallHeaders(request.signal);
    case "stall-body":
      return Effect.succeed(
        new Response(
          new ReadableStream({
            start: (controller) => controller.enqueue(new TextEncoder().encode('{"keys":[')),
            pull: () =>
              // oxlint-disable-next-line effecttsgo/new-promise -- ReadableStream's pull returns a Promise the stream awaits, and lint forbids Effect.runPromise under test/
              new Promise<void>((resolve) => {
                // oxlint-disable-next-line effecttsgo/global-timers -- the pending timer keeps the stalled body open in workerd, inside ReadableStream's pull Promise
                setTimeout(resolve, STALL_MILLIS);
              }),
            cancel: () => {
              fixture.cancelled += 1;
            },
          }),
          { status: 200 },
        ),
      );
    default:
      return Function.absurd(mode);
  }
};

export default AccessKeyFixture.make(
  { main: import.meta.url },
  Effect.succeed({
    fetch: Effect.gen(function* () {
      const incoming = yield* HttpServerRequest.HttpServerRequest;
      const request = yield* HttpServerRequest.toWeb(incoming).pipe(Effect.orDie);
      const { pathname } = new URL(request.url);

      if (pathname === "/__fixture" && request.method === "POST") {
        const text = yield* Effect.promise(() => request.text());
        const mode = yield* decodeMode(text).pipe(Effect.orDie);
        fixture.mode = mode;

        return HttpServerResponse.empty({ status: 204 });
      }

      if (pathname === "/__fixture") {
        const { fetches, aborted, cancelled } = fixture;

        return yield* HttpServerResponse.json({ fetches, aborted, cancelled });
      }

      const response = yield* answer(request);

      return HttpServerResponse.raw(response, { status: response.status });
    }),
  }),
);
