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

/** Service contract for forwarding HTTP requests verbatim to a bound Worker. */
export type ForwardService = {
  readonly forward: (input: {
    readonly request: HttpServerRequest.HttpServerRequest;
  }) => Effect.Effect<HttpServerResponse.HttpServerResponse, never, Cloudflare.Workers.WorkerEnvironment>;
};

/** Tagged error raised when a service binding's `fetch` rejects; the cause stays out of logs because it may carry cookies. */
class ForwardRejected extends Schema.TaggedError<ForwardRejected, { readonly brand: unique symbol }>()(
  "ForwardRejected",
  { cause: Schema.Defect() },
) {}

type DeclareBinding<Worker, R> = (worker: Worker) => Effect.Effect<unknown, never, R>;

/**
 * Creates a forwarding service backed by the Worker binding's raw `fetch`.
 *
 * **Details**
 *
 * Alchemy's fetch client rebuilds responses with `HttpServerResponse.fromWeb`, which re-serialises every `Set-Cookie`
 * (`@alchemy.run/cloudflare` beta.87 `src/Fetcher.ts:171`), so only the raw `fetch` returns the callee's `Response`
 * unchanged.
 */
const makeForward = Effect.fnUntraced(function* <Worker extends { readonly LogicalId: string }, R>(
  worker: Worker,
  declareBinding: DeclareBinding<Worker, R>,
) {
  yield* declareBinding(worker);

  const forward = Effect.fn("Gateway.forward", { attributes: { binding: worker.LogicalId } })(
    function* (input: { readonly request: HttpServerRequest.HttpServerRequest }) {
      const webRequest = yield* HttpServerRequest.toWeb(input.request);
      const env = yield* Cloudflare.Workers.WorkerEnvironment;
      // oxlint-disable-next-line typescript/no-unsafe-assignment -- WorkerEnvironment is Alchemy's `Record<string, any>`; `declareBinding` bound this name to the Worker, a service binding.
      const binding: ServiceBinding | undefined = env[worker.LogicalId];
      const target = yield* Effect.fromNullishOr(binding);

      return yield* Effect.tryPromise({
        try: () => target.fetch(webRequest),
        catch: (cause) => ForwardRejected.make({ cause }),
      }).pipe(Effect.map((response) => HttpServerResponse.raw(response, { status: response.status })));
    },
    Effect.tapError((error) =>
      Effect.logWarning("Forward failed").pipe(Effect.annotateLogs({ binding: worker.LogicalId, error: error._tag })),
    ),
    Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503 })),
  );

  return { forward } satisfies ForwardService;
});

/** Service that forwards gateway requests verbatim to the Auth Worker binding. */
export class AuthForward extends Context.Service<AuthForward, ForwardService>()(
  "@pourover/backend/api/Forward/AuthForward",
) {
  /** Builds an `AuthForward` service using the supplied Worker binding declaration. */
  static readonly make = <R>(declareBinding: DeclareBinding<typeof AuthWorker, R>) =>
    makeForward(AuthWorker, declareBinding);

  /** Builds an `AuthForward` layer using the supplied Worker binding declaration. */
  static readonly layerWith = <R>(declareBinding: DeclareBinding<typeof AuthWorker, R>) =>
    Layer.effect(this, this.make(declareBinding));

  /** Layer that binds `AuthWorker` through Cloudflare's Worker binding helper. */
  static readonly layer = this.layerWith(Cloudflare.Workers.bindWorker);
}

/** Service that forwards gateway requests verbatim to the Onboarding Worker binding. */
export class OnboardingForward extends Context.Service<OnboardingForward, ForwardService>()(
  "@pourover/backend/api/Forward/OnboardingForward",
) {
  /** Builds an `OnboardingForward` service using the supplied Worker binding declaration. */
  static readonly make = <R>(declareBinding: DeclareBinding<typeof OnboardingWorker, R>) =>
    makeForward(OnboardingWorker, declareBinding);

  /** Builds an `OnboardingForward` layer using the supplied Worker binding declaration. */
  static readonly layerWith = <R>(declareBinding: DeclareBinding<typeof OnboardingWorker, R>) =>
    Layer.effect(this, this.make(declareBinding));

  /** Layer that binds `OnboardingWorker` through Cloudflare's Worker binding helper. */
  static readonly layer = this.layerWith(Cloudflare.Workers.bindWorker);
}
