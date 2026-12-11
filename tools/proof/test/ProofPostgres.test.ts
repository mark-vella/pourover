import * as Array from "effect/Array";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Record from "effect/Record";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as String from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import * as TestConsole from "effect/testing/TestConsole";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import * as ProofPostgresModule from "../src/ProofPostgres.ts";
import { signal } from "./support/processes.ts";

// The run's Postgres start-up (support/withPostgres.ts) in its own Node process, over a stand-in Docker CLI
// (support/fakeDocker.sh) that hangs where asked and records every call, so these need no daemon.
const startUp = Effect.fnUntraced(function* (options: {
  readonly hang?: "create" | "stop" | undefined;
  readonly list?: ReadonlyArray<string> | undefined;
  readonly gone?: boolean | undefined;
  readonly busy?: boolean | undefined;
  readonly noImage?: boolean | undefined;
  // The stage to name; with none, the entry makes its own, as the guides' one-suite command does.
  readonly stage?: Option.Option<string> | undefined;
  readonly deadline: string;
  readonly command: ReadonlyArray<string>;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const script = yield* path.fromFileUrl(new URL("./support/withPostgres.ts", import.meta.url));
  const docker = yield* path.fromFileUrl(new URL("./support/fakeDocker.sh", import.meta.url));
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-fake-docker-" });
  const log = path.join(dir, "calls");
  const listFile = path.join(dir, "list");

  yield* fs.writeFileString(log, "");
  yield* fs.writeFileString(listFile, Array.join(options.list ?? [], "\n"));

  const handle = yield* spawner.spawn(
    ChildProcess.make("node", [script, ...options.command], {
      env: {
        PROOF_TEST_STAGE: Option.getOrUndefined(options.stage ?? Option.some("test_g3t_fake")),
        HOME: dir,
        ALCHEMY_HOME: path.join(dir, "alchemy"),
        DOCKER_BIN: docker,
        FAKE_DOCKER_LOG: log,
        FAKE_DOCKER_LIST: listFile,
        FAKE_DOCKER_HANG: options.hang ?? "",
        FAKE_DOCKER_GONE: options.gone === true ? "1" : "",
        FAKE_DOCKER_BUSY: options.busy === true ? "1" : "",
        FAKE_DOCKER_NO_IMAGE: options.noImage === true ? "1" : "",
        PROOF_TEST_DOCKER_DEADLINE: options.deadline,
      },
      extendEnv: true,
      stdout: "pipe",
      stderr: "pipe",
    }),
  );

  const printed = yield* Ref.make("");

  yield* Stream.merge(handle.stdout, handle.stderr).pipe(
    Stream.decodeText(),
    Stream.runForEach((text) => Ref.update(printed, (before) => before + text)),
    Effect.forkScoped,
  );

  const output = Ref.get(printed);

  // Waits until the run has printed the text.
  const waitFor = (text: string) =>
    output.pipe(
      Effect.filterOrFail(String.includes(text)),
      Effect.retry({ schedule: Schedule.spaced(Duration.millis(50)), times: 400 }),
    );

  const calls = fs.readFileString(log).pipe(
    Effect.map(
      Function.flow(
        String.split("\n"),
        Array.filter((line) => line !== ""),
      ),
    ),
  );

  return { handle, output, calls, waitFor };
});

const lines = Function.flow(
  String.split("\n"),
  Array.filter((line) => String.startsWith(line, "proof: ")),
);

// A process id that no process holds now: a shell that has exited.
const endedPid = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const text = yield* spawner.string(ChildProcess.make("sh", ["-c", "echo $$"]));

  return String.trim(text);
});

describe("the run's own Postgres, over a stand-in Docker", () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })((live) => {
    live.effect(
      "removes only a leftover whose runner ran in this run's world and has ended, names every other one, and takes one already gone as removed",
      () =>
        Effect.gen(function* () {
          const maybeWorld = yield* ProofPostgresModule.readWorld;
          const here = Option.getOrElse(maybeWorld, () => "unreadable");
          const ended = yield* endedPid;
          const alive = `${process.pid}`;

          const list = [
            `id-dead-here\tpourover-proof-dead-here\t${ended}\t${here}`,
            `id-live-here\tpourover-proof-live-here\t${alive}\t${here}`,
            `id-dead-elsewhere\tpourover-proof-dead-elsewhere\t${ended}\tlinux/another-boot/pid:[1]`,
            `id-no-world\tpourover-proof-no-world\t${ended}\t`,
            `id-bad-runner\tpourover-proof-bad-runner\tabc\t${here}`,
          ];

          const run = yield* startUp({ list, gone: true, deadline: "20 seconds", command: ["true"] });
          const code = yield* run.handle.exitCode;
          const output = yield* run.output;
          const calls = yield* run.calls;

          expect({
            world: Option.isSome(maybeWorld),
            code,
            removals: Array.filter(calls, (call) => String.startsWith(call, "container rm id-")),
            printed: Array.filter(lines(output), (line) => !String.startsWith(line, "proof: making")),
          }).toEqual({
            world: true,
            code: 0,
            removals: ["container rm id-dead-here -f"],
            printed: [
              `proof: removed Postgres container pourover-proof-dead-here (id-dead-here), left by a run whose process ${ended} has ended`,
              `proof: kept container pourover-proof-live-here (id-live-here): its runner, process ${alive}, is running, so it may be a live run's`,
              `proof: kept container pourover-proof-dead-elsewhere (id-dead-elsewhere) of another run: its runner, process ${ended}, ran in linux/another-boot/pid:[1], not in this run's ${here}, so this run cannot tell whether it still runs. If no run uses it, remove it: docker rm -f id-dead-elsewhere`,
              `proof: kept container pourover-proof-no-world (id-no-world) of another run: its runner, process ${ended}, ran in no recorded world, not in this run's ${here}, so this run cannot tell whether it still runs. If no run uses it, remove it: docker rm -f id-no-world`,
              `proof: kept container pourover-proof-bad-runner (id-bad-runner) of another run: its runner label, "abc", is not a process id, so this run cannot tell whether it still runs. If no run uses it, remove it: docker rm -f id-bad-runner`,
              "proof: removed Postgres container pourover-proof-test_g3t_fake",
            ],
          });
        }).pipe(Effect.scoped),
      60_000,
    );

    live.effect(
      "goes on when another run is removing the same leftover, and names the command that removes it",
      () =>
        Effect.gen(function* () {
          const maybeWorld = yield* ProofPostgresModule.readWorld;
          const here = Option.getOrElse(maybeWorld, () => "unreadable");
          const ended = yield* endedPid;

          const run = yield* startUp({
            list: [`id-dead-here\tpourover-proof-dead-here\t${ended}\t${here}`],
            busy: true,
            deadline: "20 seconds",
            command: ["true"],
          });

          const code = yield* run.handle.exitCode;
          const output = yield* run.output;
          const calls = yield* run.calls;

          expect({
            code,
            started: Array.some(calls, (call) => String.startsWith(call, "container create")),
            printed: Array.filter(lines(output), (line) => String.includes(line, "dead-here")),
          }).toEqual({
            code: 0,
            started: true,
            printed: [
              `proof: could not remove container pourover-proof-dead-here (id-dead-here), left by a run whose process ${ended} has ended (Command exited with code 1: removal of container id-dead-here is already in progress); the run goes on without it. Remove it: docker rm -f id-dead-here`,
            ],
          });
        }).pipe(Effect.scoped),
      60_000,
    );

    // The guides' one-suite command names no stage, so two in two terminals must not share a container.
    live.effect(
      "gives two starts that name no stage a container each",
      () =>
        Effect.gen(function* () {
          const containerOf = Effect.fnUntraced(function* () {
            const run = yield* startUp({ stage: Option.none(), deadline: "20 seconds", command: ["true"] });
            const code = yield* run.handle.exitCode;
            const output = yield* run.output;
            const maybeMade = Array.findFirst(lines(output), (line) => String.startsWith(line, "proof: making"));

            return { code, container: Option.map(maybeMade, (line) => String.split(line, ";")[0] ?? "") };
          }, Effect.scoped);

          const [one, two] = yield* Effect.all([containerOf(), containerOf()], { concurrency: 2 });
          const names = Array.getSomes([one.container, two.container]);

          expect({
            codes: [one.code, two.code],
            names: Array.map(names, (name) =>
              /^proof: making Postgres container pourover-proof-test_[a-z0-9_-]+_[0-9a-f]{8}$/.test(name),
            ),
            distinct: Array.dedupe(names).length,
          }).toEqual({ codes: [0, 0], names: [true, true], distinct: 2 });
        }),
      60_000,
    );

    live.effect(
      "says it pulls postgres:18 when the machine lacks it, and prints the image id it used",
      () =>
        Effect.gen(function* () {
          const run = yield* startUp({ noImage: true, deadline: "20 seconds", command: ["true"] });
          const code = yield* run.handle.exitCode;
          const output = yield* run.output;
          const calls = yield* run.calls;

          expect({
            code,
            pulls: Array.filter(calls, (call) => String.startsWith(call, "image pull")),
            pulling: String.includes(
              output,
              "proof: pulling postgres:18 (about 170 MB), which this machine does not have yet; Ctrl-C stops it",
            ),
            image: String.includes(output, "on 127.0.0.1:15998, image sha256:fake"),
          }).toEqual({ code: 0, pulls: ["image pull postgres:18"], pulling: true, image: true });
        }).pipe(Effect.scoped),
      60_000,
    );

    // SIGINT while Docker never answers the making or the removal of the container: the run waits for that step's
    // deadline, then ends. A real process, because SIGINT and the hung Docker child are the subject. The stand-in hangs
    // for an hour, so only the deadline ends the run inside the test's timeout. The step, the line after which SIGINT is
    // sent, and the run's last line.
    const hung = [
      {
        hang: "create",
        signalAfter: "proof: making Postgres container",
        last: "proof: removed Postgres container pourover-proof-test_g3t_fake",
      },
      {
        hang: "stop",
        signalAfter: "postgres: pourover-proof-test_g3t_fake on 127.0.0.1:15998",
        last: 'proof: could not remove Postgres container pourover-proof-test_g3t_fake ("Docker did not answer within 3s"); remove it: docker rm -f pourover-proof-test_g3t_fake',
      },
    ] as const;

    for (const { hang, signalAfter, last } of hung) {
      live.effect(
        `ends at its deadline when Docker never answers ${hang}, on SIGINT`,
        () =>
          Effect.gen(function* () {
            const run = yield* startUp({ hang, deadline: "3 seconds", command: ["sleep", "30"] });

            yield* run.waitFor(signalAfter);
            yield* signal(run.handle.pid, "SIGINT");

            const exit = yield* run.handle.exitCode;
            const output = yield* run.output;

            expect({ exit, last: Array.last(lines(output)) }).toEqual({ exit: 130, last: Option.some(last) });
          }).pipe(Effect.scoped),
        30_000,
      );
    }
  });
});

type Answer = { readonly exitCode: number; readonly stderr: string };

// A Docker CLI in this process. The `silent` call never answers, and `asked` holds it once the run has made it; every
// other call answers as `answers` says, by its first words, and one it does not name fails.
const exitStatus = Data.taggedEnum<ChildProcessSpawner.ExitStatus>();

const standInDocker = (input: {
  readonly answers: Record.ReadonlyRecord<string, Answer>;
  readonly silent: string;
  readonly asked: Deferred.Deferred<string>;
}) => {
  const handle = (exitCode: Effect.Effect<ChildProcessSpawner.ExitCode>, stderr: Stream.Stream<Uint8Array>) =>
    ChildProcessSpawner.makeHandle({
      pid: ChildProcessSpawner.ProcessId(1),
      exitCode,
      exitStatus: Effect.map(exitCode, (code) => exitStatus.Exited({ code })),
      isRunning: Effect.succeed(false),
      kill: () => Effect.void,
      stdin: Sink.drain,
      stdout: Stream.empty,
      stderr,
      all: stderr,
      getInputFd: () => Sink.drain,
      getOutputFd: () => Stream.empty,
      unref: Effect.succeed(Effect.void),
    });

  return ChildProcessSpawner.make((command) => {
    const words = ChildProcess.isStandardCommand(command) ? command.args : [];

    const call = Function.pipe(
      words,
      Array.map((word) => (Predicate.isString(word) ? word : "<redacted>")),
      Array.join(" "),
    );

    if (String.startsWith(call, input.silent)) {
      return Effect.as(Deferred.succeed(input.asked, call), handle(Effect.never, Stream.never));
    }

    const { exitCode, stderr } = Option.match(
      Record.findFirst(input.answers, (_, step) => String.startsWith(call, step)),
      { onNone: () => ({ exitCode: 1, stderr: `stand-in docker: unexpected ${call}` }), onSome: ([, given]) => given },
    );

    return Effect.succeed(
      handle(Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)), Stream.encodeText(Stream.make(stderr))),
    );
  });
};

// The run's Docker steps over that stand-in, with the run's own deadlines, on the test clock.
const overSilentDocker = Effect.fnUntraced(function* (options: {
  readonly answers?: Record.ReadonlyRecord<string, Answer> | undefined;
  readonly silent: string;
}) {
  const asked = yield* Deferred.make<string>();
  const docker = standInDocker({ answers: options.answers ?? {}, silent: options.silent, asked });

  const postgres = yield* ProofPostgresModule.ProofPostgres.make(ProofPostgresModule.dockerDeadlines).pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, docker),
  );

  return { postgres, asked: Deferred.await(asked) };
});

// What a step reports, as the error and as the line it prints, and how far the test clock moved from its start to its
// end.
const endOf = Effect.fnUntraced(function* <A, E>(step: Effect.Effect<A, E>) {
  const startedAt = yield* Clock.currentTimeMillis;

  return yield* step.pipe(
    Effect.flip,
    Effect.zipWith(Clock.currentTimeMillis, (error, endedAt) => ({
      error,
      printed: globalThis.String(error),
      after: endedAt - startedAt,
    })),
    Effect.forkChild,
  );
});

describe("the run's Docker deadlines, over a Docker that never answers", () => {
  it.layer(NodeServices.layer)((clocked) => {
    clocked.effect("fails the Docker check at 10 seconds when Docker never answers version", () =>
      Effect.gen(function* () {
        const { postgres, asked } = yield* overSilentDocker({ silent: "version" });
        const ended = yield* endOf(postgres.check);
        const call = yield* asked;

        yield* TestClock.adjust(ProofPostgresModule.dockerDeadlines.answer);

        const end = yield* Fiber.join(ended);

        expect({ call, ...end }).toEqual({
          call: "version --format {{.Server.Version}}",
          error: ProofPostgresModule.DockerUnavailable.make({ message: "no answer within 10s" }),
          printed: "DockerUnavailable: no answer within 10s",
          after: 10_000,
        });
      }),
    );

    clocked.effect("fails the start at 10 seconds when Docker never lists leftover containers", () =>
      Effect.gen(function* () {
        const { postgres, asked } = yield* overSilentDocker({ silent: "container ls" });
        const ended = yield* endOf(postgres.start({ stage: "test_g3t_fake", variables: [] }).pipe(Effect.scoped));

        yield* asked;
        yield* TestClock.adjust(ProofPostgresModule.dockerDeadlines.answer);

        const end = yield* Fiber.join(ended);

        expect(end).toEqual({
          error: ProofPostgresModule.PostgresNotStarted.make({
            container: "pourover-proof-test_g3t_fake",
            message: '"Docker listed no containers within 10s"',
          }),
          printed: 'PostgresNotStarted: "Docker listed no containers within 10s"',
          after: 10_000,
        });
      }),
    );

    clocked.effect(
      "says every 30 seconds of a pull that it still pulls, and fails the start at the pull's 10 minutes",
      () =>
        Effect.gen(function* () {
          const { postgres, asked } = yield* overSilentDocker({
            answers: {
              "container ls": { exitCode: 0, stderr: "" },
              "image inspect": { exitCode: 1, stderr: "Error response from daemon: No such image: postgres:18" },
            },
            silent: "image pull",
          });

          const ended = yield* endOf(postgres.start({ stage: "test_g3t_fake", variables: [] }).pipe(Effect.scoped));

          yield* asked;
          yield* TestClock.adjust(ProofPostgresModule.dockerDeadlines.pull);

          const end = yield* Fiber.join(ended);
          const printed = yield* TestConsole.errorLines;

          expect({ ...end, lines: printed.length, first: Array.take(printed, 3), last: Array.last(printed) }).toEqual({
            error: ProofPostgresModule.PostgresNotStarted.make({
              container: "pourover-proof-test_g3t_fake",
              message: "postgres:18 was not pulled within 10m",
            }),
            printed: "PostgresNotStarted: postgres:18 was not pulled within 10m",
            after: 600_000,
            lines: 20,
            first: [
              "proof: pulling postgres:18 (about 170 MB), which this machine does not have yet; Ctrl-C stops it",
              "proof: still pulling postgres:18 after 30s; Ctrl-C stops it",
              "proof: still pulling postgres:18 after 1m; Ctrl-C stops it",
            ],
            last: Option.some("proof: still pulling postgres:18 after 9m 30s; Ctrl-C stops it"),
          });
        }),
    );
  });
});
