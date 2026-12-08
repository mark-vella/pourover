import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as Test from "@alchemy.run/test/Vitest";

const ResolvedWorker = Schema.fromJsonString(
  Schema.Struct({
    props: Schema.Struct({
      workersDev: Schema.optional(Schema.Unknown),
      domain: Schema.optional(Schema.Unknown),
      routes: Schema.optional(Schema.Unknown),
      observability: Schema.optional(Schema.Unknown),
    }),
    attr: Schema.Struct({ workerName: Schema.String, routes: Schema.Array(Schema.Unknown) }),
    bindings: Schema.Array(
      Schema.Struct({
        data: Schema.Struct({
          bindings: Schema.Struct({ type: Schema.String, name: Schema.String }).pipe(Schema.Array, Schema.optional),
        }),
      }),
    ),
  }),
);

const decodeResolvedWorker = Schema.decodeUnknownEffect(ResolvedWorker);

export const resolvedWorkers = Effect.fnUntraced(function* (stack: string, workers: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // The stage Test.make deploys to, not whichever stage another run left first in the folder.
  const stageDir = path.resolve(".alchemy", "state", stack, Test.defaultStage());

  return yield* Effect.forEach(
    workers,
    (worker) =>
      Effect.gen(function* () {
        const text = yield* fs.readFileString(path.join(stageDir, `${worker}.json`));
        const { props, attr, bindings } = yield* decodeResolvedWorker(text);
        const all = Array.flatMap(bindings, ({ data }) => data.bindings ?? []);

        const propRoutes = Array.isArray(props.routes) ? props.routes : [];

        const named = (type: string) =>
          Array.sort(
            Function.pipe(
              all,
              Array.filter((binding) => binding.type === type),
              Array.map(({ name }) => name),
            ),
            Order.String,
          );

        return {
          worker,
          workerName: attr.workerName,
          workersDev: props.workersDev ?? null,
          domain: props.domain ?? null,
          routes: [...attr.routes, ...propRoutes],
          services: named("service"),
          durableObjects: named("durable_object_namespace"),
          plainText: named("plain_text"),
          observability: props.observability ?? null,
        };
      }),
    { concurrency: 1 },
  );
});
