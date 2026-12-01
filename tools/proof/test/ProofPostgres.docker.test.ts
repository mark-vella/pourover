import * as Array from "effect/Array";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { runnerLabel } from "../src/ProofPostgres.ts";
import { signal } from "./support/processes.ts";

// These need a running Docker daemon, so pnpm check leaves them out (tools/proof/package.json). Run them with
// pnpm --filter @pourover/proof test:docker.

// One Docker CLI call, for what the test observes: the containers the runs left, and a query inside one.
const docker = Effect.fnUntraced(function* (args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  return yield* Effect.scoped(
    Effect.flatMap(spawner.spawn(ChildProcess.make("docker", args)), (handle) =>
      handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
    ),
  );
});

const ourContainers = docker([
  "container",
  "ls",
  "--all",
  "--filter",
  `label=${runnerLabel}`,
  "--format",
  "{{.Names}}",
]).pipe(
  Effect.map((text) =>
    Array.filter(String.split("\n")(text), (line) => String.startsWith("pourover-proof-test_g3t_")(line)),
  ),
);

// The run's start-up alone, in its own Node process (support/withPostgres.ts), with Alchemy's home folders empty. The
// command it runs prints both URLs, then waits for the given file to exist. Every line it prints is kept.
const startRun = Effect.fnUntraced(function* (stage: string, release: string, wrapper: ReadonlyArray<string> = []) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const script = yield* path.fromFileUrl(new URL("./support/withPostgres.ts", import.meta.url));
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-home-" });

  const wait = `echo "urls $POUROVER_TEST_POSTGRES_URL $AUTH_GRANTS_LOCAL_ADMIN_URL"; while [ ! -e "$0" ]; do sleep 0.1; done`;

  const [command, ...before] = [...wrapper, "node"] as const;

  const handle = yield* spawner.spawn(
    ChildProcess.make(command ?? "node", [...before, script, "sh", "-c", wait, release], {
      // TMPDIR too: a run killed with SIGKILL cannot remove its temporary Alchemy folder, so it goes in the test's own.
      env: { HOME: home, ALCHEMY_HOME: path.join(home, "alchemy"), TMPDIR: home, PROOF_TEST_STAGE: stage },
      extendEnv: true,
      stdout: "pipe",
      stderr: "pipe",
    }),
  );

  const lines = yield* Ref.make<ReadonlyArray<string>>([]);

  yield* Stream.merge(handle.stdout, handle.stderr).pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach((line) => Ref.update(lines, Array.append(line))),
    Effect.forkScoped,
  );

  const line = (prefix: string) =>
    Ref.get(lines).pipe(
      Effect.map(Array.findFirst((found) => String.startsWith(prefix)(found))),
      Effect.flatMap(Effect.fromOption),
      Effect.retry({ schedule: Schedule.spaced(Duration.millis(100)), times: 1200 }),
    );

  return { handle, line, lines: Ref.get(lines) };
});

// The "urls" line: each URL's port and database, in order.
const targetsOf = (line: string) =>
  Array.map(
    Array.fromIterable(String.matchAll(/@127\.0\.0\.1:(\d+)\/(\w+)/g)(line)),
    ([, port = "", database = ""]) => ({
      port,
      database,
    }),
  );

describe("the run's own Postgres", () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })((live) => {
    live.effect(
      "gives two overlapping runs their own container, port and databases, and removes both",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-pg-" });
          const first = yield* startRun("test_g3t_one", path.join(dir, "one"));
          const second = yield* startRun("test_g3t_two", path.join(dir, "two"));
          const urlsOne = yield* first.line("urls ");
          const urlsTwo = yield* second.line("urls ");

          yield* docker([
            "exec",
            "pourover-proof-test_g3t_one",
            "psql",
            "-U",
            "postgres",
            "-d",
            "backend_test",
            "-c",
            "create table only_here (id int)",
          ]);

          const inTwo = yield* docker([
            "exec",
            "pourover-proof-test_g3t_two",
            "psql",
            "-U",
            "postgres",
            "-d",
            "backend_test",
            "-Atc",
            "select count(*) from pg_tables where tablename = 'only_here'",
          ]);

          const both = yield* ourContainers;

          yield* fs.writeFileString(path.join(dir, "one"), "");
          yield* fs.writeFileString(path.join(dir, "two"), "");

          const codes = yield* Effect.all([first.handle.exitCode, second.handle.exitCode], { concurrency: 1 });
          const left = yield* ourContainers;

          const one = targetsOf(urlsOne);
          const two = targetsOf(urlsTwo);

          expect({
            databases: [Array.map(one, (target) => target.database), Array.map(two, (target) => target.database)],
            onePort: Array.dedupe(Array.map(one, (target) => target.port)).length,
            samePort: Array.getUnsafe(one, 0).port === Array.getUnsafe(two, 0).port,
            tableInTwo: String.trim(inTwo),
            both: Array.sort(both, Order.String),
            codes,
            left,
          }).toEqual({
            databases: [
              ["backend_test", "postgres"],
              ["backend_test", "postgres"],
            ],
            onePort: 1,
            samePort: false,
            tableInTwo: "0",
            both: ["pourover-proof-test_g3t_one", "pourover-proof-test_g3t_two"],
            codes: [0, 0],
            left: [],
          });
        }).pipe(Effect.scoped),
      240_000,
    );

    live.effect(
      "removes its container on SIGINT and SIGTERM, also while the container is being made",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-pg-" });

          const stopped = yield* Effect.forEach(
            [
              { stage: "test_g3t_int_early", name: "SIGINT", after: "early" },
              { stage: "test_g3t_term_early", name: "SIGTERM", after: "early" },
              { stage: "test_g3t_int_ready", name: "SIGINT", after: "ready" },
              { stage: "test_g3t_term_ready", name: "SIGTERM", after: "ready" },
            ] as const,
            ({ stage, name, after }) =>
              Effect.gen(function* () {
                const run = yield* startRun(stage, path.join(dir, stage));

                // Early: once Docker lists the container, before the server is ready.
                yield* after === "early"
                  ? ourContainers.pipe(
                      Effect.filterOrFail(Array.contains(`pourover-proof-${stage}`)),
                      Effect.retry({ schedule: Schedule.spaced(Duration.millis(20)), times: 3000 }),
                    )
                  : run.line("urls ");

                const pid = run.handle.pid;

                yield* signal(pid, name);

                const code = yield* run.handle.exitCode;
                const left = yield* ourContainers;

                return { stage, name, code, left };
              }).pipe(Effect.scoped),
            { concurrency: 1 },
          );

          expect(Array.map(stopped, ({ left }) => left)).toEqual([[], [], [], []]);
        }).pipe(Effect.scoped),
      240_000,
    );

    live.effect(
      "leaves its container on SIGKILL, and the next run removes it before it starts its own",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-pg-" });
          const killed = yield* startRun("test_g3t_killed", path.join(dir, "killed"));

          yield* killed.line("urls ");
          yield* signal(killed.handle.pid, "SIGKILL");
          // A process ended by a signal fails exitCode, so wait for the end either way.
          yield* Effect.exit(killed.handle.exitCode);

          const afterKill = yield* ourContainers;

          // The killed run's command still waits on its file, so release it.
          yield* fs.writeFileString(path.join(dir, "killed"), "");

          const next = yield* startRun("test_g3t_next", path.join(dir, "next"));

          yield* next.line("urls ");

          const during = yield* ourContainers;

          yield* fs.writeFileString(path.join(dir, "next"), "");

          const code = yield* next.handle.exitCode;
          const lines = yield* next.lines;
          const left = yield* ourContainers;

          expect({
            afterKill,
            removed: Array.some(lines, (line) =>
              String.startsWith("proof: removed Postgres container pourover-proof-test_g3t_killed (")(line),
            ),
            during,
            code,
            left,
          }).toEqual({
            afterKill: ["pourover-proof-test_g3t_killed"],
            removed: true,
            during: ["pourover-proof-test_g3t_next"],
            code: 0,
            left: [],
          });
        }).pipe(Effect.scoped),
      240_000,
    );

    // A Docker daemon serves every pid namespace that reaches its socket, so a process id seen from another one names
    // nothing. Run in a new user and pid namespace (unshare), a run must keep a container whose runner it cannot see.
    live.effect(
      "keeps a container whose runner ran in another pid namespace, and names the command that removes it",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-pg-" });
          const killed = yield* startRun("test_g3t_host", path.join(dir, "host"));

          yield* killed.line("urls ");
          yield* signal(killed.handle.pid, "SIGKILL");
          yield* Effect.exit(killed.handle.exitCode);
          yield* fs.writeFileString(path.join(dir, "host"), "");

          const elsewhere = yield* startRun("test_g3t_elsewhere", path.join(dir, "elsewhere"), [
            "unshare",
            "--user",
            "--map-root-user",
            "--pid",
            "--fork",
            "--mount-proc",
          ]);

          yield* elsewhere.line("urls ");

          const during = yield* ourContainers;

          yield* fs.writeFileString(path.join(dir, "elsewhere"), "");
          yield* Effect.exit(elsewhere.handle.exitCode);

          const printed = yield* elsewhere.lines;

          const kept = Array.some(printed, (line) =>
            String.startsWith("proof: kept container pourover-proof-test_g3t_host (")(line),
          );

          const afterElsewhere = yield* ourContainers;

          // From the killed run's own namespace, its container is a true leftover.
          const next = yield* startRun("test_g3t_after", path.join(dir, "after"));

          yield* next.line("urls ");
          yield* fs.writeFileString(path.join(dir, "after"), "");
          yield* Effect.exit(next.handle.exitCode);

          const left = yield* ourContainers;

          expect({ during: Array.sort(during, Order.String), kept, afterElsewhere, left }).toEqual({
            during: ["pourover-proof-test_g3t_elsewhere", "pourover-proof-test_g3t_host"],
            kept: true,
            afterElsewhere: ["pourover-proof-test_g3t_host"],
            left: [],
          });
        }).pipe(Effect.scoped),
      240_000,
    );
  });
});
