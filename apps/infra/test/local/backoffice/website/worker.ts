import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as Cloudflare from "@alchemy.run/cloudflare";

import { BackofficeGateway } from "@pourover/backend/backoffice/binding";

import { BackofficeWebsiteFixture } from "./binding.ts";

type RawGateway = { readonly fetch: (request: Request) => Promise<Response> };

export default BackofficeWebsiteFixture.make(
  { main: import.meta.url },
  Effect.gen(function* () {
    yield* Cloudflare.Workers.bindWorker(BackofficeGateway);
    const env: Record<string, RawGateway | undefined> = yield* Cloudflare.Workers.WorkerEnvironment;

    return {
      fetch: Effect.gen(function* () {
        const incoming = yield* HttpServerRequest.HttpServerRequest;
        const request = yield* HttpServerRequest.toWeb(incoming).pipe(Effect.orDie);
        const gateway = yield* Effect.fromNullishOr(env[BackofficeGateway.LogicalId]).pipe(Effect.orDie);
        const response = yield* Effect.promise(() => gateway.fetch(request));

        return HttpServerResponse.raw(response, { status: response.status });
      }),
    };
  }),
);
