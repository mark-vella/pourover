import * as Alchemy from "alchemy";
import { AlchemyContext } from "alchemy";
import * as Alchemist from "alchemy/Alchemist";
import { InMemoryService, State } from "alchemy/State";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Console from "effect/Console";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Formatter from "effect/Formatter";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Predicate from "effect/Predicate";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Record from "effect/Record";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as String from "effect/String";

import * as Docker from "@alchemy.run/docker";

import { exists } from "./processes.ts";

// The variables the two Postgres suites read, and the database each gets. The grants suite drops and recreates the
// public schema of its database (docs/guides/database.md section 3), so the backend suite has its own.
const postgresVariables: Record.ReadonlyRecord<string, (port: number) => string> = {
  POUROVER_TEST_POSTGRES_URL: (port) => `postgres://postgres@127.0.0.1:${port}/backend_test`,
  AUTH_GRANTS_LOCAL_ADMIN_URL: (port) => `postgresql://postgres@127.0.0.1:${port}/postgres?sslmode=disable`,
};

// Every container a run starts carries the run's stage, the runner's process id and the runner's world: the boot id of
// its kernel and the inode of its process-id namespace. A process id names a process only inside one namespace of one
// boot, and one Docker daemon serves every namespace and machine that reaches its socket, so a later run judges a
// runner's process only when its own world is the same (sweep, below).
const stageLabel = "pourover.proof.stage";

/** Docker container label recording the runner process id that started a proof Postgres container. */
export const runnerLabel = "pourover.proof.runner";

const worldLabel = "pourover.proof.world";

const stackName = "PouroverProofPostgres";

// Alchemy stamps its stack on every container it creates (createInternalTags, alchemy/src/Tags.ts:39-47, applied at
// @alchemy.run/docker/src/Container.ts:927-943), so the sweep selects only containers this stack made.
const stackLabel = `alchemy::stack=${stackName}`;

/** Failure raised when the Docker daemon does not answer a version check. */
export class DockerUnavailable extends Schema.TaggedError<DockerUnavailable, { readonly brand: unique symbol }>()(
  "DockerUnavailable",
  { message: Schema.String },
) {}

/** Failure raised when a proof Postgres container fails to start or become healthy. */
export class PostgresNotStarted extends Schema.TaggedError<PostgresNotStarted, { readonly brand: unique symbol }>()(
  "PostgresNotStarted",
  { container: Schema.String, message: Schema.String },
) {}

type StartedPostgres = {
  readonly container: string;
  readonly port: number;
  // The id of the postgres:18 image the container runs, which the tag alone does not fix.
  readonly image: string;
  // Each of the variables asked for, with the URL of its database on this server.
  readonly urls: Record.ReadonlyRecord<string, string>;
};

type ProofPostgresService = {
  // The variables a started server can answer.
  readonly variables: ReadonlyArray<string>;
  // Docker answers: its daemon reports a version.
  readonly check: Effect.Effect<void, DockerUnavailable>;
  // A PostgreSQL 18 for the run, ready to take connections, removed when the scope closes.
  readonly start: (input: {
    readonly stage: string;
    readonly variables: ReadonlyArray<string>;
  }) => Effect.Effect<StartedPostgres, PostgresNotStarted, Scope.Scope>;
};

const firstLine = Function.flow(String.trim, String.split("\n"), Array.headNonEmpty);

// Docker's own words for a failed Docker call, such as "removal of container … is already in progress".
const dockerReason = (error: PlatformError.PlatformError) => firstLine(error.reason.description ?? error.message);

// What a person reads of a failure: Docker's own words for a Docker call, any other error's message without its type
// name.
const messageOf = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);

  if (PlatformError.isPlatformError(error)) {
    return dockerReason(error);
  }

  return firstLine(Predicate.isError(error) ? error.message : Formatter.format(error));
};

// The stack of examples/docker-postgres/alchemy.run.ts:24-56 in repos/alchemy, for one run: the image, and one
// container with no volume or network. Its data lives in a tmpfs over the image's volume, so nothing outlives the
// container. "127.0.0.1:" as the external port publishes it on loopback only, at a port Docker picks: the provider
// passes it on as `-p 127.0.0.1::5432/tcp` (@alchemy.run/docker/src/Container.ts:1059-1066), and reports the port Docker
// assigned (toPortAttributes, :1647-1658).
const postgresStack = (input: {
  readonly container: string;
  readonly stage: string;
  readonly world: string;
  readonly rows: Parameters<typeof InMemoryService>[0];
}) =>
  Alchemy.Stack(
    stackName,
    { providers: Docker.providers(), state: Layer.succeed(State, InMemoryService(input.rows)) },
    Effect.gen(function* () {
      const image = yield* Docker.RemoteImage("postgres-image", { name: "postgres", tag: "18", alwaysPull: false });

      const postgres = yield* Docker.Container("postgres", {
        name: input.container,
        image,
        environment: { POSTGRES_HOST_AUTH_METHOD: "trust", POSTGRES_DB: "backend_test" },
        ports: [{ external: "127.0.0.1:", internal: 5432 }],
        tmpfs: [{ path: "/var/lib/postgresql" }],
        labels: { [stageLabel]: input.stage, [runnerLabel]: `${process.pid}`, [worldLabel]: input.world },
        // The image opens TCP only after its first-start initialisation, which created backend_test.
        healthcheck: {
          cmd: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U postgres -d backend_test"],
          interval: "1 second",
          timeout: "5 seconds",
          retries: 90,
        },
        start: true,
      });

      return { ports: postgres.ports, image: image.imageId };
    }),
  );

// How long each Docker step may take. A step that runs uninterruptibly needs its own bound, or a Docker call that never
// returns makes the run deaf to every signal but SIGKILL.
type DockerDeadlines = {
  // `docker version`, and the listing of leftovers. It answered in 16 to 76 ms on this machine.
  readonly answer: Duration.Duration;
  // A first pull of postgres:18, which stays interruptible. Its 13 amd64 layers, 168.5 MB compressed, downloaded in
  // 8.5 s here (not extracted, so not a whole pull).
  readonly pull: Duration.Duration;
  // Making and starting the container, uninterruptible, with the image already pulled.
  readonly make: Duration.Duration;
  // Removing it, or one leftover: Docker's `stop` waits up to 10 s for the server before `rm`.
  readonly remove: Duration.Duration;
  // How often a pull still running says so.
  readonly progress: Duration.Duration;
};

/** Default timeouts for Docker version checks, image pulls, container creation, and container removal. */
export const dockerDeadlines: DockerDeadlines = {
  answer: Duration.seconds(10),
  pull: Duration.minutes(10),
  make: Duration.minutes(2),
  remove: Duration.minutes(1),
  progress: Duration.seconds(30),
};

const readyWithin = Duration.seconds(90);

const imageRef = "postgres:18";

/** Effect reading the kernel boot and PID-namespace identifier that scopes process-id liveness checks. */
export const readWorld = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const linux = Effect.gen(function* () {
    const boot = yield* fs.readFileString("/proc/sys/kernel/random/boot_id");
    const namespace = yield* fs.readLink("/proc/self/ns/pid");

    return [`linux`, String.trim(boot), namespace];
  });

  const darwin = spawner
    .string(ChildProcess.make("sysctl", ["-n", "kern.bootsessionuuid"]))
    .pipe(Effect.map((uuid) => [`darwin`, String.trim(uuid)]));

  const parts = yield* linux.pipe(
    Effect.catch(() => darwin),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  );

  return Option.liftPredicate(
    Array.join(parts, "/"),
    () => parts.length > 1 && Array.every(parts, (part) => part !== ""),
  );
});

const noWorld = "unknown";

/** Service that checks Docker availability and manages ephemeral Postgres 18 containers for proof runs. */
export class ProofPostgres extends Context.Service<ProofPostgres, ProofPostgresService>()(
  "@pourover/proof/ProofPostgres",
  {
    make: Effect.fnUntraced(function* (deadlines: DockerDeadlines) {
      const fs = yield* FileSystem.FileSystem;
      // Alchemy's Docker CLI client, the one its providers run (DOCKER_BIN picks another binary).
      const dockerClient = yield* Layer.build(Docker.dockerLive());
      const maybeWorld = yield* readWorld;

      const withDocker = <A, E>(effect: Effect.Effect<A, E, Docker.Docker>) =>
        Effect.provideContext(effect, dockerClient);

      const noAnswer = `no answer within ${Duration.format(deadlines.answer)}`;

      const check = withDocker(
        Effect.flatMap(Docker.Docker, (docker) => docker.run(["version", "--format", "{{.Server.Version}}"])),
      ).pipe(
        Effect.asVoid,
        // Docker's own reason, such as "failed to connect to the docker API at unix:///var/run/docker.sock".
        Effect.mapError((error) => DockerUnavailable.make({ message: dockerReason(error) })),
        Effect.timeoutOrElse({
          duration: deadlines.answer,
          orElse: () => DockerUnavailable.make({ message: noAnswer }),
        }),
        Effect.withSpan("Proof.ProofPostgres.check"),
      );

      // The containers this stack made for earlier runs. One is removed only when its runner lived in this run's
      // world and its process is gone there, judged as the heavy-run lock judges a holder (HeavyRunLock.ts,
      // isRunning). Every other one may belong to a live run, so it is kept and named. A leftover is a dead run's, so
      // one that cannot be removed is named and left, and the run goes on.
      const sweep = Effect.gen(function* () {
        const docker = yield* Docker.Docker;

        const listed = yield* docker
          .run([
            "container",
            "ls",
            "--all",
            "--filter",
            `label=${runnerLabel}`,
            "--filter",
            `label=${stackLabel}`,
            "--format",
            `{{.ID}}\t{{.Names}}\t{{.Label "${runnerLabel}"}}\t{{.Label "${worldLabel}"}}`,
          ])
          .pipe(
            Effect.timeoutOrElse({
              duration: deadlines.answer,
              orElse: () => Effect.fail(`Docker listed no containers within ${Duration.format(deadlines.answer)}`),
            }),
          );

        const found = Function.pipe(
          listed.stdout,
          String.split("\n"),
          Array.filter((line) => String.trim(line) !== ""),
          Array.map((line) => {
            const [id, name = "", runner = "", from = ""] = String.split(line, "\t");

            return { id, name, runner, from };
          }),
        );

        const outcomes = yield* Effect.forEach(
          found,
          (entry) =>
            Effect.gen(function* () {
              const { id, name, runner, from } = entry;

              const kept = (reason: string) =>
                Console.error(
                  `proof: kept container ${name} (${id}) of another run: ${reason}, so this run cannot tell whether it still runs. If no run uses it, remove it: docker rm -f ${id}`,
                ).pipe(Effect.as("kept" as const));

              if (!Option.contains(maybeWorld, from)) {
                return yield* kept(
                  `its runner, process ${runner}, ran in ${from === "" ? "no recorded world" : from}, not in this run's ${Option.getOrElse(maybeWorld, () => "unreadable world")}`,
                );
              }

              const pid = Number(runner);

              if (!Number.isInteger(pid) || pid <= 0) {
                return yield* kept(`its runner label, "${runner}", is not a process id`);
              }

              const running = yield* exists(pid);

              // Most often a live run of this machine; its runner may also be an unrelated process with a reused id.
              if (running) {
                yield* Console.error(
                  `proof: kept container ${name} (${id}): its runner, process ${pid}, is running, so it may be a live run's`,
                );

                return "live" as const;
              }

              // Another run's sweep may remove it first. Docker then answers "No such container", which counts as
              // removed, or "removal of container … is already in progress", which fails like any other reason.
              return yield* docker.container.remove(id, true).pipe(
                Effect.catchReason("PlatformError", "NotFound", () => Effect.void),
                Effect.mapError(dockerReason),
                Effect.timeoutOrElse({
                  duration: deadlines.remove,
                  orElse: () => Effect.fail(`no answer within ${Duration.format(deadlines.remove)}`),
                }),
                Effect.andThen(
                  Console.error(
                    `proof: removed Postgres container ${name} (${id}), left by a run whose process ${runner} has ended`,
                  ),
                ),
                Effect.as("removed" as const),
                Effect.catch((reason) =>
                  Console.error(
                    `proof: could not remove container ${name} (${id}), left by a run whose process ${runner} has ended (${reason}); the run goes on without it. Remove it: docker rm -f ${id}`,
                  ).pipe(Effect.as("unremoved" as const)),
                ),
              );
            }),
          { concurrency: 1 },
        );

        yield* Effect.annotateCurrentSpan({
          removed: Array.filter(outcomes, (outcome) => outcome === "removed").length,
          kept: Array.filter(outcomes, (outcome) => outcome === "kept").length,
          live: Array.filter(outcomes, (outcome) => outcome === "live").length,
          unremoved: Array.filter(outcomes, (outcome) => outcome === "unremoved").length,
        });
      }).pipe(Effect.withSpan("Proof.ProofPostgres.sweep"));

      const healthy = (container: string) =>
        withDocker(
          Effect.flatMap(Docker.Docker, (docker) => docker.container.inspect(container)).pipe(
            Effect.filterOrFail(
              (info) => info.State.Health?.Status === "healthy",
              () => PostgresNotStarted.make({ container, message: `not ready within ${Duration.format(readyWithin)}` }),
            ),
            Effect.retry({ schedule: Schedule.spaced(Duration.millis(250)) }),
            Effect.timeoutOrElse({
              duration: readyWithin,
              orElse: () =>
                PostgresNotStarted.make({ container, message: `not ready within ${Duration.format(readyWithin)}` }),
            }),
          ),
        );

      // A line every `progress` while a pull runs, since Docker's own progress goes to Alchemy's debug log.
      const stillPulling = (after: Duration.Duration): Effect.Effect<never> =>
        Effect.sleep(deadlines.progress).pipe(
          Effect.andThen(
            Console.error(`proof: still pulling ${imageRef} after ${Duration.format(after)}; Ctrl-C stops it`),
          ),
          Effect.andThen(Effect.suspend(() => stillPulling(Duration.sum(after, deadlines.progress)))),
        );

      // The image, pulled here when it is missing, outside the uninterruptible deploy, so Ctrl-C stops a long pull.
      const pullIfMissing = (container: string) =>
        withDocker(
          Effect.gen(function* () {
            const docker = yield* Docker.Docker;

            const present = yield* docker.image.inspect(imageRef).pipe(
              Effect.as(true),
              Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(false)),
            );

            yield* Effect.annotateCurrentSpan({ pulled: !present });

            if (!present) {
              yield* Console.error(
                `proof: pulling ${imageRef} (about 170 MB), which this machine does not have yet; Ctrl-C stops it`,
              );
              yield* docker.image.pull(imageRef).pipe(Effect.raceFirst(stillPulling(deadlines.progress)));
            }
          }),
        ).pipe(
          Effect.timeoutOrElse({
            duration: deadlines.pull,
            orElse: () =>
              PostgresNotStarted.make({
                container,
                message: `${imageRef} was not pulled within ${Duration.format(deadlines.pull)}`,
              }),
          }),
          Effect.withSpan("Proof.ProofPostgres.pull"),
        );

      const start = Effect.fn("Proof.ProofPostgres.start")(function* (input: {
        readonly stage: string;
        readonly variables: ReadonlyArray<string>;
      }) {
        const { stage, variables } = input;
        const container = `pourover-proof-${stage}`;
        const rows = {};
        const stack = postgresStack({ container, stage, world: Option.getOrElse(maybeWorld, () => noWorld), rows });

        // An interrupt stays one, and a PostgresNotStarted keeps its own message.
        const failed = (cause: Cause.Cause<unknown>) => {
          if (Cause.hasInterruptsOnly(cause)) {
            return Effect.interrupt;
          }

          const error = Cause.squash(cause);

          return Schema.is(PostgresNotStarted)(error)
            ? error
            : PostgresNotStarted.make({ container, message: messageOf(cause) });
        };

        // Alchemy's runtime folder goes to a temporary folder of the run's, not to .alchemy in the working directory
        // (AlchemyContextLive reads the one provided, alchemy/src/AlchemyContext.ts:35-52).
        const dotAlchemy = yield* fs
          .makeTempDirectoryScoped({ prefix: "pourover-proof-alchemy-" })
          .pipe(Effect.catchCause(failed));

        const alchemist = yield* Layer.build(Alchemist.layer()).pipe(
          Effect.provideService(AlchemyContext, { dotAlchemy, dev: false, adopt: false, updateStateStore: false }),
          Effect.catchCause(failed),
        );

        // Alchemy's own destroy of the stack, from the same rows. A create cut short leaves a row without
        // attributes, whose container Alchemy looks up by its name and removes
        // (repos/alchemy/packages/alchemy/src/Apply.ts:2241-2300), and a container already gone counts as removed
        // (@alchemy.run/docker/src/Container.ts:769-773).
        const remove = Alchemist.plan({ stack, stage, operation: "destroy" }).pipe(
          Effect.flatMap(Alchemist.apply),
          Effect.scoped,
          Effect.provideContext(alchemist),
          Effect.timeoutOrElse({
            duration: deadlines.remove,
            orElse: () => Effect.fail(`Docker did not answer within ${Duration.format(deadlines.remove)}`),
          }),
          Effect.andThen(Console.error(`proof: removed Postgres container ${container}`)),
          Effect.catchCause((cause) =>
            Console.error(
              `proof: could not remove Postgres container ${container} (${messageOf(cause)}); remove it: docker rm -f ${container}`,
            ),
          ),
        );

        yield* withDocker(sweep).pipe(Effect.catchCause(failed));

        yield* pullIfMissing(container).pipe(Effect.catchCause(failed));

        // Registered before the deploy, so a failure half way still removes what it made.
        yield* Effect.addFinalizer(() => remove);

        yield* Console.error(
          `proof: making Postgres container ${container}; Ctrl-C now waits for it, at most ${Duration.format(deadlines.make)}, then removes it`,
        );

        // Uninterruptible: an interrupt that stops the Docker CLI mid-create lets the destroy look before the daemon
        // has made the container, which then stays (measured: 4 of 5 interrupts in the first 2.2 seconds). So an
        // interrupt waits for the deploy, and the finalizer then removes it. The deadline still ends a Docker call
        // that never returns: timeoutOrElse races it in an interruptible fiber (effect/src/internal/effect.ts:1863).
        const output = yield* Alchemist.plan({ stack, stage, operation: "deploy" }).pipe(
          Effect.flatMap(Alchemist.apply),
          Effect.scoped,
          Effect.provideContext(alchemist),
          Effect.timeoutOrElse({
            duration: deadlines.make,
            orElse: () =>
              PostgresNotStarted.make({
                container,
                message: `Docker did not make the container within ${Duration.format(deadlines.make)}`,
              }),
          }),
          Effect.uninterruptible,
          Effect.catchCause(failed),
        );

        const port = yield* Record.get(output.ports, "5432/tcp").pipe(
          Effect.fromOption,
          Effect.mapError(() =>
            PostgresNotStarted.make({ container, message: "Docker reported no port for 5432/tcp" }),
          ),
        );

        yield* healthy(container).pipe(Effect.catchCause(failed));

        const urls = Function.pipe(
          variables,
          Array.flatMap((name) =>
            Option.match(Record.get(postgresVariables, name), {
              onNone: () => [],
              onSome: (url) => [[name, url(port)] as const],
            }),
          ),
          Record.fromEntries,
        );

        return { container, port, image: output.image, urls } satisfies StartedPostgres;
      });

      return { variables: Record.keys(postgresVariables), check, start } satisfies ProofPostgresService;
    }),
  },
) {
  /** Creates a `ProofPostgres` layer configured with custom Docker step deadlines. */
  static readonly layerWith = (deadlines: DockerDeadlines) => Layer.effect(this, this.make(deadlines));

  /** Layer that provides `ProofPostgres` with {@link dockerDeadlines}. */
  static readonly layer = this.layerWith(dockerDeadlines);
}
