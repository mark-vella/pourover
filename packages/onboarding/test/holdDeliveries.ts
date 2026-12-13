import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as Domain from "@alchemy.run/domain";

type ModelHost = Effect.Success<ReturnType<Domain.Platform["Service"]["model"]>>;

type PolicyStore = Effect.Success<ReturnType<ModelHost["policy"]>>;

type Delivery = Parameters<PolicyStore["receive"]>[0];

export const holdDeliveries = (policyName: string) => {
  const held: globalThis.Array<{ readonly delivery: Delivery; readonly store: PolicyStore }> = [];
  const runs: globalThis.Array<number> = [];

  const layer = Layer.effect(
    Domain.Platform,
    Effect.gen(function* () {
      const platform = yield* Domain.Platform;

      return {
        ...platform,
        model: (model) =>
          Effect.map(platform.model(model), (host) => ({
            ...host,
            policy: (policy, kit) =>
              kit.name === policyName
                ? Effect.map(
                    host.policy(policy, {
                      ...kit,
                      run: (delivery) =>
                        Effect.sync(() => runs.push(delivery.seq)).pipe(Effect.andThen(kit.run(delivery))),
                    }),
                    (store) => ({
                      receive: (delivery) =>
                        Effect.sync(() => held.push({ delivery, store })).pipe(Effect.andThen(store.receive(delivery))),
                    }),
                  )
                : host.policy(policy, kit),
          })),
      } satisfies Domain.Platform["Service"];
    }),
  );

  const redeliver = (seq: number) =>
    Effect.suspend(() => {
      const found = Array.findFirst(held, ({ delivery }) => delivery.seq === seq);

      return Option.match(found, {
        onNone: () => Effect.die(`${policyName} received no delivery of seq ${seq}`),
        onSome: ({ store, delivery }) => store.receive(delivery),
      });
    });

  const runsOf = (seq: number) => Array.filter(runs, (run) => run === seq).length;

  return { layer, redeliver, runsOf };
};
