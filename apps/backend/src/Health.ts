import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export type HealthService = {
  readonly check: Effect.Effect<"ok">;
};

export class Health extends Context.Service<Health, HealthService>()("@pourover/backend/Health", {
  make: Effect.gen(function* () {
    const check = Effect.succeed<"ok">("ok");

    return { check };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
