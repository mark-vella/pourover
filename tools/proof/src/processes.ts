import * as Array from "effect/Array";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

// Signal 0 checks that a process, or with a negative id every process of a group, exists without touching it. EPERM
// means it exists under another user. Effect has no process-table service, so these are the raw calls.
export const exists = (id: number) =>
  Effect.sync(() => {
    try {
      process.kill(id, 0);

      return true;
    } catch (error) {
      return Predicate.hasProperty(error, "code") && error.code === "EPERM";
    }
  });

const signal = (id: number, name: NodeJS.Signals) =>
  Effect.sync(() => {
    try {
      process.kill(id, name);
    } catch {
      // Already gone.
    }
  });

// Every process below root in the process table (`ps -A -o pid= -o ppid=`, which Linux and macOS both read).
const descendants = Effect.fnUntraced(function* (root: number) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const table = yield* Effect.scoped(
    Effect.flatMap(spawner.spawn(ChildProcess.make("ps", ["-A", "-o", "pid=", "-o", "ppid="])), (handle) =>
      handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
    ),
  );

  const pairs = Function.pipe(
    String.split("\n")(table),
    Array.map((line) =>
      Array.map(
        Array.filter(String.split(" ")(String.trim(line)), (field) => field !== ""),
        Number,
      ),
    ),
    Array.filter((fields) => fields.length === 2),
  );

  const found: globalThis.Array<number> = [];
  let frontier = [root];

  while (Array.isReadonlyArrayNonEmpty(frontier)) {
    const parents = new Set(frontier);

    frontier = Array.getSomes(
      Array.map(pairs, ([pid = 0, ppid = 0]) => (parents.has(ppid) ? Option.some(pid) : Option.none())),
    );
    found.push(...frontier);
  }

  return found;
});

// Stops a suite and everything it started. A suite's own process group does not hold every process below it: Alchemy's
// local sidecar starts a group of its own for workerd (repos/alchemy/packages/alchemy/src/Local/RpcSpawner.ts:160-166),
// and a test runner that dies on SIGTERM leaves it running. So this reads the tree before signalling, sends SIGTERM to
// each process and to the suite's group, then SIGKILL to whatever is left once stopWithin has passed.
export const stopTree = Effect.fn("Proof.stopTree")(function* ({
  leader,
  stopWithin,
}: {
  readonly leader: number;
  readonly stopWithin: Duration.Duration;
}) {
  const tree = yield* descendants(leader).pipe(
    Effect.tapError((error) =>
      Console.error(
        `proof: could not read the process table (${error.message}), so only the suite's own process group is stopped; a process it started in another group, such as workerd, may keep running`,
      ),
    ),
    Effect.orElseSucceed(() => []),
  );

  const everyone = [-leader, leader, ...tree];

  yield* Effect.forEach(everyone, (id) => signal(id, "SIGTERM"), { concurrency: 1 });

  const alive = Effect.filter(everyone, exists);

  const left = yield* alive.pipe(
    Effect.repeat({
      schedule: Schedule.spaced(Duration.millis(100)),
      until: (running) => !Array.isReadonlyArrayNonEmpty(running),
    }),
    Effect.timeoutOption(stopWithin),
  );

  if (Option.isNone(left)) {
    const stubborn = yield* alive;

    yield* Effect.forEach(stubborn, (id) => signal(id, "SIGKILL"), { concurrency: 1 });
  }
});
