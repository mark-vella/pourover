import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Schema from "effect/Schema";

import * as Cloudflare from "@alchemy.run/cloudflare";

import { AuthWorker } from "@pourover/backend/auth/binding";

import { AuthBindingProbe } from "./binding.ts";

const NativeMessage = Schema.TaggedStruct("Request", {
  id: Schema.String,
  tag: Schema.String,
  payload: Schema.Record(Schema.String, Schema.Json),
  headers: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
});

type NativeMessage = typeof NativeMessage.Type;

const decodeNativeMessage = Schema.decodeUnknownEffect(Schema.fromJsonString(NativeMessage));

type RawAuth = {
  readonly fetch: (request: Request) => Promise<Response>;
  readonly call: (message: NativeMessage) => Promise<Schema.Json>;
};

export default AuthBindingProbe.make(
  { main: import.meta.url },
  Effect.gen(function* () {
    yield* Cloudflare.Workers.bindWorker(AuthWorker);
    const env: Record<string, RawAuth | undefined> = yield* Cloudflare.Workers.WorkerEnvironment;

    return {
      fetch: Effect.gen(function* () {
        const incoming = yield* HttpServerRequest.HttpServerRequest;
        const request = yield* HttpServerRequest.toWeb(incoming).pipe(Effect.orDie);
        const auth = yield* Effect.fromNullishOr(env[AuthWorker.LogicalId]).pipe(Effect.orDie);
        const { pathname } = new URL(request.url);

        if (pathname === "/native") {
          const text = yield* Effect.promise(() => request.text());
          const message = yield* decodeNativeMessage(text).pipe(Effect.orDie);
          const answered = yield* Effect.promise(() => auth.call(message));

          return yield* HttpServerResponse.json(answered);
        }

        if (pathname === "/native-lost") {
          const text = yield* Effect.promise(() => request.text());
          const message = yield* decodeNativeMessage(text).pipe(Effect.orDie);
          yield* Effect.promise(() => auth.call(message));

          return HttpServerResponse.empty({ status: 502 });
        }

        const target = request.headers.get("x-auth-target") ?? "/";
        const body = yield* request.method === "GET" ? Effect.undefined : Effect.promise(() => request.text());
        const headers = new Headers(request.headers);
        headers.delete("x-auth-target");

        const init: RequestInit = { method: request.method, headers, redirect: "manual" };

        if (body !== undefined) {
          init.body = body;
        }

        const response = yield* Effect.promise(() => auth.fetch(new Request(`http://auth.internal${target}`, init)));

        return HttpServerResponse.raw(response, { status: response.status });
      }),
    };
  }),
);
