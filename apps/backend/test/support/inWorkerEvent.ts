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
 * Runs `effect` as the Onboarding Worker's event does, with the RuntimeContext every External System operation asks
 * for since Alchemy beta.88 (`Shape` in @alchemy.run/domain src/ExternalSystem.ts). Its `get` dies, so a read of a
 * runtime value fails the test.
 */
export const inWorkerEvent = Effect.provideService(Alchemy.RuntimeContext, runtime);
