import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Cloudflare from "@alchemy.run/cloudflare";

import { AccessCertificates } from "@pourover/backend/access/AccessAssertion";

import { AccessKeyFixture } from "./binding.ts";

type Fetcher = { readonly fetch: (request: Request, init: RequestInit) => Promise<Response> };

export const keyRequests = { started: 0, pending: 0, signalsAborted: 0, bodiesCancelled: 0 };

const observeCancel = (response: Response) => {
  if (response.body === null) {
    return response;
  }

  const reader = response.body.getReader();

  return new Response(
    new ReadableStream<Uint8Array>({
      // oxlint-disable-next-line effecttsgo/async-function -- ReadableStream's underlying source pull returns a Promise the stream awaits
      pull: async (controller) => {
        const chunk = await reader.read();

        if (chunk.done) {
          controller.close();
        } else {
          controller.enqueue(chunk.value);
        }
      },
      cancel: (reason) => {
        keyRequests.bodiesCancelled += 1;

        return reader.cancel(reason);
      },
    }),
    { status: response.status, headers: response.headers },
  );
};

export const fixtureCertificates = Layer.effect(
  AccessCertificates,
  Effect.gen(function* () {
    yield* Cloudflare.Workers.bindWorker(AccessKeyFixture);
    const env: Record<string, Fetcher | undefined> = yield* Cloudflare.Workers.WorkerEnvironment;

    return {
      fetch: ({ request, signal }: { readonly request: Request; readonly signal: AbortSignal }) => {
        const fixture = env[AccessKeyFixture.LogicalId];

        if (fixture === undefined) {
          return Promise.reject(new Error("no key fixture binding"));
        }

        keyRequests.started += 1;
        keyRequests.pending += 1;
        signal.addEventListener(
          "abort",
          () => {
            keyRequests.signalsAborted += 1;
          },
          { once: true },
        );

        return fixture
          .fetch(request, { signal })
          .then(observeCancel)
          .finally(() => {
            keyRequests.pending -= 1;
          });
      },
    };
  }),
);
