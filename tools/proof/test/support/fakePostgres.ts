import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Record from "effect/Record";
import * as Ref from "effect/Ref";

import { DockerUnavailable, ProofPostgres } from "../../src/ProofPostgres.ts";

// A run whose suites need no Postgres: any call to it is a defect.
export const noPostgres = Layer.succeed(
  ProofPostgres,
  ProofPostgres.of({
    variables: ["POUROVER_TEST_POSTGRES_URL", "AUTH_GRANTS_LOCAL_ADMIN_URL"],
    check: Effect.die("the run asked Docker, though no suite needs Postgres"),
    start: () => Effect.die("the run started Postgres, though no suite needs it"),
  }),
);

// A stand-in that writes down what the run asked of it: each start with its variables, and each removal.
// It answers the variables it is given, so a test can use names no developer's shell sets.
export const recordingPostgres = Effect.fnUntraced(function* ({
  docker,
  variables,
}: {
  readonly docker: "up" | "down";
  readonly variables: ReadonlyArray<string>;
}) {
  const events = yield* Ref.make<ReadonlyArray<string>>([]);
  const note = (event: string) => Ref.update(events, Array.append(event));

  const layer = Layer.succeed(
    ProofPostgres,
    ProofPostgres.of({
      variables,
      check:
        docker === "up"
          ? note("check")
          : Effect.andThen(note("check"), Effect.fail(DockerUnavailable.make({ message: "no daemon" }))),
      start: Effect.fnUntraced(function* (input) {
        yield* note(`start ${Array.join(input.variables, ",")}`);
        yield* Effect.addFinalizer(() => note("removed"));

        return {
          container: "pourover-proof-fake",
          port: 15999,
          image: "sha256:fake",
          urls: Record.fromEntries(Array.map(input.variables, (name) => [name, `postgres://fake/${name}`] as const)),
        };
      }),
    }),
  );

  return { layer, events: Ref.get(events) };
});
