import { RuntimeContext } from "alchemy";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as WorkflowEngine from "effect/workflow/WorkflowEngine";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { Platform } from "@alchemy.run/domain/Platform";

/** Decoded native Durable Object placement observation recorded inside a deployed Worker. */
export type NativeObservation = typeof NativeObservation.Type;

type ObservationVia = typeof ObservationVia.Type;

const ObservationVia = Schema.Literal("finished-start");

/** Schema for a placement observation captured from DurableObjectState inside a running object. */
export const NativeObservation = Schema.Struct({
  phase: Schema.String,
  className: Schema.String,
  key: Schema.String,
  inObject: Schema.Boolean,
  id: Schema.String.pipe(Schema.NullOr),
  idName: Schema.String.pipe(Schema.NullOr),
  jurisdiction: Schema.String.pipe(Schema.NullOr),
  via: ObservationVia.pipe(Schema.optionalKey),
});

const OBSERVATION_LIMIT = 400;

/** Durable Object class that persists native placement observations for domain-placement drills. */
export class PlacementLog extends Cloudflare.DurableObject<PlacementLog>()(
  "PlacementLog",
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;

    // oxlint-disable-next-line effecttsgo/return-effect-in-gen -- Alchemy's two-stage Durable Object form returns the instance Effect.
    return Effect.succeed({
      record: (observation: NativeObservation) =>
        state.storage.put(
          `obs:${observation.phase}:${observation.className}:${observation.key}:${observation.id ?? "none"}${observation.via === undefined ? "" : `:${observation.via}`}`,
          observation,
        ),
      list: () =>
        state.storage
          .list<NativeObservation>({ prefix: "obs:", limit: OBSERVATION_LIMIT })
          .pipe(Effect.map((rows) => Array.fromIterable(rows.values()))),
    });
  }),
) {}

type ObserveInput = {
  readonly className: string;
  readonly key: string;
  readonly via?: ObservationVia | undefined;
};

const causeKind = (cause: Cause.Cause<unknown>) => {
  if (Cause.hasInterruptsOnly(cause)) {
    return "interrupt";
  }

  return Cause.hasDies(cause) ? "defect" : "failure";
};

class Recorder extends Context.Service<
  Recorder,
  {
    readonly observe: (input: ObserveInput) => Effect.Effect<void>;
  }
>()("@pourover/infra/test/domain-placement/NativeObservation/Recorder", {
  make: Effect.gen(function* () {
    const logs = yield* PlacementLog;
    const phase = yield* Config.String("E2_PHASE").pipe(Config.withDefault("plan"));
    const log = logs.jurisdiction("eu");
    const seen = new Set<string>();

    const observe = Effect.fnUntraced(
      function* (input: ObserveInput) {
        const { className, key, via } = input;
        const maybeNative = yield* Effect.serviceOption(Cloudflare.DurableObjectState);
        const maybeRuntime = yield* Effect.serviceOption(RuntimeContext);

        const located: NativeObservation = Option.match(maybeNative, {
          onNone: () => ({ phase, className, key, inObject: false, id: null, idName: null, jurisdiction: null }),
          onSome: (state) => ({
            phase,
            className,
            key,
            inObject: true,
            id: state.id.toString(),
            idName: state.id.name ?? null,
            jurisdiction: state.id.jurisdiction ?? null,
          }),
        });

        const observation: NativeObservation = via === undefined ? located : { ...located, via };

        const seenKey = `${className}:${key}:${observation.id ?? "none"}:${via ?? ""}`;

        if (seen.has(seenKey)) {
          return;
        }

        if (Option.isNone(maybeRuntime)) {
          yield* Effect.logWarning("placement observation outside a runtime context");

          return;
        }

        yield* log.getByName("log").record(observation).pipe(Effect.provideService(RuntimeContext, maybeRuntime.value));
        seen.add(seenKey);
      },
      Effect.catchCause((cause) => Effect.logWarning("placement observation not recorded", { kind: causeKind(cause) })),
    );

    return { observe };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}

const ObservedPlatform = Layer.effect(
  Platform,
  Effect.gen(function* () {
    const real = yield* Platform;
    const { observe } = yield* Recorder;

    return Platform.of({
      keys: real.keys,
      model: (model) =>
        Effect.map(real.model(model), (host) => ({
          ...host,
          // A label per block: the model's one class, `<Model>.Domain`, names each block's object `<label>/<key>`
          // (@alchemy.run/domain src/Cloudflare/Version.ts:3-12).
          aggregate: (aggregate, kit) =>
            host.aggregate(aggregate, {
              ...kit,
              handle: (input) =>
                observe({ className: `${model.modelName}.${aggregate.aggregateName}Aggregate`, key: input.id }).pipe(
                  Effect.andThen(kit.handle(input)),
                ),
            }),
          view: (view, kit) =>
            host.view(view, {
              ...kit,
              observe: (key, deliveries) => (effect) =>
                Function.pipe(
                  observe({ className: `${model.modelName}.${view.viewName}View`, key }),
                  Effect.andThen(effect),
                  kit.observe(key, deliveries),
                ),
              push: (key, subscription, snapshot, entries) =>
                observe({ className: `${model.modelName}.${view.viewName}View`, key }).pipe(
                  Effect.andThen(kit.push(key, subscription, snapshot, entries)),
                ),
            }),
          projection: (projection, kit) =>
            host.projection(projection, {
              ...kit,
              run: (key, batch) =>
                observe({ className: `${model.modelName}.${projection.projectionName}Projection`, key }).pipe(
                  Effect.andThen(kit.run(key, batch)),
                ),
            }),
          stream: (stream, kit) =>
            host.stream(stream, {
              ...kit,
              push: (key, subscription, meta, entries, latest) =>
                observe({ className: `${model.modelName}.${stream.streamName}Stream`, key }).pipe(
                  Effect.andThen(kit.push(key, subscription, meta, entries, latest)),
                ),
            }),
          policy: (policy, kit) =>
            host.policy(policy, {
              ...kit,
              run: (delivery) =>
                observe({ className: `${model.modelName}.${policy.policyName}Policy`, key: delivery.key }).pipe(
                  Effect.andThen(kit.run(delivery)),
                ),
            }),
        })),
    });
  }),
);

const ObservedEngine = Layer.effect(
  WorkflowEngine.WorkflowEngine,
  Effect.gen(function* () {
    const real = yield* WorkflowEngine.WorkflowEngine;
    const { observe } = yield* Recorder;

    return WorkflowEngine.WorkflowEngine.of({
      ...real,
      register: (workflow, execute) =>
        real.register(workflow, (payload, executionId) =>
          observe({
            className: `${Function.pipe(workflow._tag, String.replace("/", "."))}Workflow`,
            key: executionId,
          }).pipe(Effect.andThen(execute(payload, executionId))),
        ),
    });
  }),
);

const OBSERVED_START = "Counters.MirrorFirstWorkflow";

// The model's one class holds the workflow's run objects too, and only a workflow route's instance has `start`
// (`listedRuns` in @alchemy.run/domain src/Cloudflare/index.ts:291-326). The Counters model has one workflow.
const OBSERVED_CLASS = "Counters.Domain";

const ObservedWorker = Layer.effect(
  Cloudflare.Worker.Self,
  Effect.gen(function* () {
    const worker = yield* Cloudflare.Worker;
    const { observe } = yield* Recorder;

    const withObservedStart = (exported: Cloudflare.DurableObjectExport): Cloudflare.DurableObjectExport => ({
      ...exported,
      // oxlint-disable effecttsgo/any-unknown-in-error-context -- alchemy types an export's constructor requirements as `any` (`alchemy/src/Workers/DurableObject.ts:43`), and the wrapper keeps them as they are.
      constructor: Effect.map(exported.constructor, (instance) =>
        Effect.map(instance, (execution) => {
          const start = Predicate.hasProperty(execution, "start") ? execution.start : undefined;

          return Predicate.isFunction(start)
            ? {
                ...execution,
                start: (executionId: string, ...rest: ReadonlyArray<unknown>) =>
                  Effect.tap(
                    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- the pinned engine declares its execution object as Record<string, unknown> (DurableObjectEngine.ts ObjectImpl), so its start is untyped.
                    Effect.suspend(() => start(executionId, ...rest)),
                    (result) =>
                      Predicate.isString(result)
                        ? observe({ className: OBSERVED_START, key: executionId, via: "finished-start" })
                        : Effect.void,
                  ),
              }
            : execution;
        }),
      ),
      // oxlint-enable effecttsgo/any-unknown-in-error-context
    });

    const observedExport: typeof worker.export = (name, value) =>
      worker.export(
        name,
        name === OBSERVED_CLASS && Cloudflare.isDurableObjectExport(value) ? withObservedStart(value) : value,
      );

    return new Proxy(worker, {
      get: (target, property, receiver) =>
        // oxlint-disable-next-line anti-slop/no-reflect-get -- a Proxy forwards every other Worker field to the real Worker unchanged.
        property === "export" ? observedExport : Reflect.get(target, property, receiver),
    });
  }),
);

/** Wraps a Domain platform layer so every aggregate, view, projection, stream, policy, and workflow records placement. */
export const observedPlatform = <E, R>(factory: Layer.Layer<Platform | WorkflowEngine.WorkflowEngine, E, R>) =>
  Layer.merge(ObservedPlatform, ObservedEngine).pipe(
    Layer.provide(factory.pipe(Layer.provide(ObservedWorker), Layer.provideMerge(Recorder.layer))),
  );
