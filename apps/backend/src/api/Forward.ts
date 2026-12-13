import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as Cloudflare from "@alchemy.run/cloudflare";

import { AuthWorker } from "../auth/binding.ts";
import { OnboardingWorker } from "../onboarding/binding.ts";

type ServiceBinding = {
  readonly fetch: (request: Request) => Promise<Response>;
};

export type ForwardService = {
  readonly forward: (input: {
    readonly request: HttpServerRequest.HttpServerRequest;
  }) => Effect.Effect<HttpServerResponse.HttpServerResponse, never, Cloudflare.Workers.WorkerEnvironment>;
};

/** The binding's `fetch` rejected. The cause stays out of the log: it may carry the request's cookie. */
class ForwardRejected extends Schema.TaggedError<ForwardRejected, { readonly brand: unique symbol }>()(
  "ForwardRejected",
  { cause: Schema.Defect() },
) {}

type DeclareBinding<Worker, R> = (worker: Worker) => Effect.Effect<unknown, never, R>;

/**
 * Uses the binding's raw `fetch`. Alchemy's fetch client hands the request on, but it rebuilds the response with
 * `HttpServerResponse.fromWeb`, which re-serialises every `Set-Cookie` (`@alchemy.run/cloudflare` beta.87
 * `src/Fetcher.ts:171`), so only the raw `fetch` returns the callee's `Response` unchanged.
 */
const makeForward = Effect.fnUntraced(function* <Worker extends { readonly LogicalId: string }, R>(
  worker: Worker,
  declareBinding: DeclareBinding<Worker, R>,
) {
  yield* declareBinding(worker);

  const logicalId = worker.LogicalId;

  const forward = Effect.fn("Gateway.forward", { attributes: { binding: logicalId } })(
    function* ({ request }: { readonly request: HttpServerRequest.HttpServerRequest }) {
      const webRequest = yield* HttpServerRequest.toWeb(request);
      const env = yield* Cloudflare.Workers.WorkerEnvironment;
      // oxlint-disable-next-line typescript/no-unsafe-assignment -- WorkerEnvironment is Alchemy's `Record<string, any>`; `declareBinding` bound this name to the Worker, a service binding.
      const binding: ServiceBinding | undefined = env[logicalId];
      const target = yield* Effect.fromNullishOr(binding);

      const response = yield* Effect.tryPromise({
        try: () => target.fetch(webRequest),
        catch: (cause) => ForwardRejected.make({ cause }),
      });

      return HttpServerResponse.raw(response, { status: response.status });
    },
    Effect.tapError((error) =>
      Effect.logWarning("Forward failed").pipe(Effect.annotateLogs({ binding: logicalId, error: error._tag })),
    ),
    Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503 })),
  );

  return { forward } satisfies ForwardService;
});

export class AuthForward extends Context.Service<AuthForward, ForwardService>()(
  "@pourover/backend/api/Forward/AuthForward",
) {
  static readonly make = <R>(declareBinding: DeclareBinding<typeof AuthWorker, R>) =>
    makeForward(AuthWorker, declareBinding);

  static readonly layerWith = <R>(declareBinding: DeclareBinding<typeof AuthWorker, R>) =>
    Layer.effect(this, this.make(declareBinding));

  static readonly layer = this.layerWith(Cloudflare.Workers.bindWorker);
}

export class OnboardingForward extends Context.Service<OnboardingForward, ForwardService>()(
  "@pourover/backend/api/Forward/OnboardingForward",
) {
  static readonly make = <R>(declareBinding: DeclareBinding<typeof OnboardingWorker, R>) =>
    makeForward(OnboardingWorker, declareBinding);

  static readonly layerWith = <R>(declareBinding: DeclareBinding<typeof OnboardingWorker, R>) =>
    Layer.effect(this, this.make(declareBinding));

  static readonly layer = this.layerWith(Cloudflare.Workers.bindWorker);
}
