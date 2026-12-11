import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

const runtime: Alchemy.BaseRuntimeContext = {
  Type: "Cloudflare.Worker",
  id: "Onboarding",
  env: {},
  get: () => Effect.die("no runtime value is read here"),
  set: (id) => Effect.succeed(id),
};

/**
 * Combinator that provides a stub Onboarding Worker `RuntimeContext` whose `get` dies if read.
 *
 * **Details**
 *
 * Every External System operation requires `Alchemy.RuntimeContext` since Alchemy beta.88 (`Shape` in
 * `@alchemy.run/domain src/ExternalSystem.ts`). Providing a failing `get` ensures tests detect unexpected runtime reads.
 */
export const inWorkerEvent = Effect.provideService(Alchemy.RuntimeContext, runtime);
