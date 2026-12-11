import { Self } from "alchemy/Self";
import { StackContext } from "alchemy/StackContext";
import type { DurableObjectExport } from "alchemy/Workers/DurableObject";
import type { WorkerRuntimeContextLike } from "alchemy/Workers/Worker";
import { makeDurableObjectBridge } from "alchemy/Workers/Workerd/DurableObjectBridge";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as Function from "effect/Function";
import * as Headers from "effect/http/Headers";
import * as HttpTraceContext from "effect/http/HttpTraceContext";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Scheduler from "effect/Scheduler";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as TestClock from "effect/testing/TestClock";

import { DurableObjectState, fromDurableObjectState } from "@alchemy.run/cloudflare/Workers/DurableObjectState";
import type { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import { WorkerEnvironment } from "@alchemy.run/cloudflare/Workers/WorkerRuntime";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";

import * as OnboardingPlatform from "../../src/onboarding/onboardingPlatform.ts";
import * as FakeDurableObjectState from "./fakeDurableObjectState.ts";

/** Virtual clock operations for advancing and settling the in-process Cloudflare host. */
export interface HostClockService {
  /** Wait until the host has no task left to run: every fiber is done or parked on a virtual sleep. */
  readonly settle: Effect.Effect<void>;
  /** Move virtual time forward by `duration`, stopping at each pending sleep on the way and settling after each. */
  readonly advanceBy: (input: { readonly duration: Duration.Input }) => Effect.Effect<void>;
  /** Move virtual time forward to `at`, as `advanceBy` does. Dies if the clock cannot pass a sleep due on the way. */
  readonly advanceTo: (input: { readonly at: DateTime.Utc }) => Effect.Effect<void>;
}

/**
 * Virtual time service for the in-process host, starting at {@link hostEpoch}.
 *
 * `settle` and every advance die if a gated section, a fake storage call or an alarm handler died meanwhile. `layer`
 * builds it with the `Clock` and `Scheduler` it shares state with, so it has no `make` or `layer` of its own.
 */
export class HostClock extends Context.Service<HostClock, HostClockService>()(
  "@pourover/backend/test/support/InProcessCloudflare/HostClock",
) {}

/** A lease as a queue stores it, or any other value, which Domain reads as corrupt. */
type StoredLease = typeof StoredLease.Type;

/** A drain's stored lease: an expiry, an owner with one, or any other text, which Domain reads as corrupt. */
const StoredLease = Schema.Union([
  Schema.Finite,
  Schema.Struct({ owner: Schema.String, expiresAt: Schema.Finite }),
  Schema.String,
]);

/** A queue drain's durable callback row in Alchemy's alarm scheduler. */
type DrainRow = typeof DrainRow.Type;

const DrainRow = Schema.Struct({
  version: Schema.String,
  runAt: Schema.Finite,
  retryAt: Schema.Finite.pipe(Schema.NullOr),
  attempts: Schema.Finite,
});

/** A delivery accepted by a policy's inbox, identified by source stream and sequence number. */
export interface SeenDelivery {
  readonly source: string;
  readonly seq: number;
}

/** A hosted object's Domain queue, as a test reads it: times in epoch milliseconds, rows and markers by seq. */
export interface QueueState {
  readonly lease: StoredLease | null;
  readonly alarm: number | null;
  /** The queue drain's durable callback rows in Alchemy's alarm scheduler. */
  readonly drains: ReadonlyArray<DrainRow>;
  /** The seqs of the rows staged and not yet acknowledged. */
  readonly rows: ReadonlyArray<number>;
  /** The deliveries a policy's inbox has accepted, by source stream and seq; none for an outbox. */
  readonly seen: ReadonlyArray<SeenDelivery>;
}

/** Domain's two queues: an aggregate's or View's outbox, and a policy's inbox. */
type QueueName = "outbox" | "inbox";

/**
 * Storage call that a queue drain makes at each lifecycle step.
 *
 * Maps to `queue` in `@alchemy.run/domain/src/DurableObjects.ts` (as patched): listing a page of its rows once it
 * holds the lease (not its first look for any row), deleting a row it acknowledges, deleting its lease as it releases
 * it, and upserting its durable callback's row (`schedule` in `alchemy/src/Workers/Workerd/AlarmCallback.ts`).
 * `rescheduleDrain` matches every such upsert, each staging of rows included, so plant it once the rows are staged to
 * reach a busy drain's reschedule.
 */
type QueueStep = "listRows" | "acknowledgeRow" | "releaseLease" | "rescheduleDrain";

/** Operations for inspecting and faulting hosted objects' Domain queues in tests. */
export interface HostQueuesService {
  /** Reads one hosted object's queue without passing its gate or any planted fault. Dies if no such object exists. */
  readonly queueOf: (input: { readonly object: string; readonly queue: QueueName }) => Effect.Effect<QueueState>;
  /**
   * Stores `lease` as the object's queue lease now, as another writer of its storage would. Dies if no such object
   * exists. A lease Domain cannot decode is planted too: the host does not report a gated section that dies of it only.
   */
  readonly writeLease: (input: {
    readonly object: string;
    readonly queue: QueueName;
    readonly lease: StoredLease;
  }) => Effect.Effect<void>;
  /**
   * Stores a raw JSON value under `key` on one hosted object now, as corrupted or legacy storage would hold it. Dies
   * if no such object exists.
   */
  readonly writeKey: (input: {
    readonly object: string;
    readonly key: string;
    readonly value: Schema.Json;
  }) => Effect.Effect<void>;
  /**
   * Fails the object's next storage call for `step` once. The failure is planted, so the host reports neither it nor a
   * gated section or alarm handler that dies of it only. The object need not exist yet, but the test fails if the
   * fault never fires.
   */
  readonly failOnce: (input: {
    readonly object: string;
    readonly queue: QueueName;
    readonly step: QueueStep;
  }) => Effect.Effect<void>;
  /**
   * Stores `lease` once, just before or just after the object's next storage call for `step`, as `failOnce` plants,
   * and as `writeLease` does for a lease Domain cannot decode.
   */
  readonly writeLeaseOnce: (input: {
    readonly object: string;
    readonly queue: QueueName;
    readonly step: QueueStep;
    readonly when: "before" | "after";
    readonly lease: StoredLease;
  }) => Effect.Effect<void>;
}

/**
 * The hosted objects' Domain queues, which a test reads by object id, the class and the object's name, such as
 * `Onboarding.Domain/Onboarding.AccountWritePolicy/…`.
 */
export class HostQueues extends Context.Service<HostQueues, HostQueuesService>()(
  "@pourover/backend/test/support/InProcessCloudflare/HostQueues",
) {}

/** Lifecycle control for restarting the hosted in-process worker over existing storage. */
export interface HostProcessService {
  /**
   * Replaces the hosted process once it is at rest, as a deploy replaces workerd's.
   *
   * Every object keeps its storage and native alarm and loses everything in memory, and its next event or alarm runs a
   * new instance of the class the latest composition built on this host exported. Build that composition first. Dies
   * if anything but the native alarms is still running once the host settles: a gated section, an alarm handler, a
   * sleep, a pending task, work in `waitUntil`, or a defect no settle has reported.
   *
   * Unlike a deploy, it deletes no class: one that only an earlier composition exported still runs. And the earlier
   * composition's services stay callable, on the new instances. No test relies on either.
   */
  readonly restart: Effect.Effect<void>;
}

/** The hosted process, which a test replaces to deploy a second composition over the same storage. */
export class HostProcess extends Context.Service<HostProcess, HostProcessService>()(
  "@pourover/backend/test/support/InProcessCloudflare/HostProcess",
) {}

interface Plant {
  readonly queue: QueueName;
  readonly step: QueueStep;
  readonly fault: "fail" | { readonly when: "before" | "after"; readonly lease: StoredLease };
}

interface StorageCall {
  readonly method: string;
  readonly args: ReadonlyArray<unknown>;
}

/** Whether a native storage call, by its method and first argument, is the one a drain makes at a step. */
const queueSteps: globalThis.Record<
  QueueStep,
  (input: { readonly queue: QueueName; readonly call: StorageCall }) => boolean
> = {
  listRows: (input) => {
    const [options] = input.call.args;

    return (
      input.call.method === "list" &&
      Predicate.hasProperty(options, "prefix") &&
      options.prefix === `${input.queue}:` &&
      !(Predicate.hasProperty(options, "limit") && options.limit === 1)
    );
  },
  acknowledgeRow: (input) => {
    const [key] = input.call.args;

    return (
      input.call.method === "delete" &&
      Predicate.isString(key) &&
      Function.pipe(key, String.startsWith(`${input.queue}:`))
    );
  },
  releaseLease: (input) => {
    const [key] = input.call.args;

    return input.call.method === "delete" && key === `${input.queue}-lease`;
  },
  rescheduleDrain: (input) => {
    const [query, callback, id] = input.call.args;

    return (
      input.call.method === "sql.exec" &&
      Predicate.isString(query) &&
      Function.pipe(query, String.includes("INSERT INTO alchemy_alarm_callbacks")) &&
      callback === `domain:${input.queue}` &&
      id === "drain"
    );
  },
};

const MAX_SETTLE_TURNS = 10_000;

/** Where the host's virtual clock starts. Alchemy's alarm scheduler refuses a time at or before the epoch. */
const hostEpoch = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");

interface Defect {
  readonly source: string;
  readonly cause: Cause.Cause<unknown>;
}

/** `Self("Cloudflare.Worker")`'s key, typed as the `Worker` requirement Domain's Cloudflare host names. */
// oxlint-disable-next-line effecttsgo/service-not-as-class -- the identifier must be the `Worker` requirement itself, not a new class, so the key is a value, as Alchemy's own GenericService builds it (alchemy/src/Util/service.ts)
const WorkerSelf = Context.Service<Worker, Worker>(Self("Cloudflare.Worker").key);

const TRACEPARENT_KEY = "~alchemy/traceparent";

/**
 * `takeRpcTraceContext` of `@alchemy.run/cloudflare/src/Workers/internal/RpcTraceContext.ts`, which the package keeps
 * internal: a hosted class's stub appends the caller's `traceparent` as a last argument, and the bridge strips it.
 */
const takeTraceContext = (args: ReadonlyArray<unknown>) => {
  const last = args.at(-1);

  const traceparent =
    Predicate.hasProperty(last, TRACEPARENT_KEY) && Record.keys(last).length === 1 ? last[TRACEPARENT_KEY] : undefined;

  return Predicate.isString(traceparent)
    ? ([args.slice(0, -1), HttpTraceContext.w3c(Headers.fromRecordUnsafe({ traceparent }))] as const)
    : ([args, Option.none()] as const);
};

type FakeState = ReturnType<typeof FakeDurableObjectState.fakeDurableObjectState>;

type NativeState = FakeState["native"];

/** What a test may touch of a hosted object's native state: its input gate and its `waitUntil`. */
export interface HostedObject {
  readonly id: string;
  readonly blockConcurrencyWhile: NativeState["blockConcurrencyWhile"];
  readonly waitUntil: NativeState["waitUntil"];
}

/** Test-only reach into the hosted objects. */
export interface HostOptions {
  /** Called with each object's input gate and `waitUntil` as the object is made. */
  readonly onObject?: ((object: HostedObject) => void) | undefined;
  /** Suppress `gateDied` reporting for cases that deliberately raise defects inside a gated Durable Object call. */
  readonly allowGateDefects?: boolean | undefined;
}

interface NativeNamespace {
  readonly getByName: (name: string) => object;
  readonly jurisdiction: () => NativeNamespace;
}

interface ExtendedWork {
  readonly object: string;
  readonly since: number;
}

interface LiveObject {
  readonly stub: object;
  readonly gateHeld: () => boolean;
  readonly fire: () => Promise<void>;
}

interface PersistedEntry {
  readonly className: string;
  readonly name: string;
  readonly storage: FakeDurableObjectState.PersistedObject;
  readonly peek: FakeState["peek"];
  readonly poke: FakeState["poke"];
}

type WorkerBinding = { readonly kind: "durableObject"; readonly className: string } | { readonly kind: "workflow" };

interface WorkerBindingSpec {
  readonly type: string;
  readonly name: string;
  readonly className?: string | undefined;
}

/** workerd's `DurableObject` base class, as far as the bridge's `super(state, env)` reaches. */
class FakeDurableObjectBase {
  readonly ctx: NativeState;
  readonly env: globalThis.Record<string, NativeNamespace>;
  constructor(state: NativeState, env: globalThis.Record<string, NativeNamespace>) {
    this.ctx = state;
    this.env = env;
  }
}

const makeHost = Effect.gen(function* () {
  let pendingTasks = 0;
  const deadlines: globalThis.Array<number> = [];
  const defects: globalThis.Array<Defect> = [];
  /** Each tracked `waitUntil` promise's object, and the teardown turn it was handed over at. */
  const extended = new Map<Promise<void>, ExtendedWork>();
  let restTurns = 0;

  /** Records a defect for the next `settle` or teardown, unless all it holds is a failure a test planted. */
  const report = (defect: Defect) => {
    const planted =
      Array.isReadonlyArrayNonEmpty(defect.cause.reasons) &&
      Array.every(
        defect.cause.reasons,
        (reason) =>
          Cause.isDieReason(reason) &&
          Predicate.isError(reason.defect) &&
          FakeDurableObjectState.isPlantedFailure(reason.defect),
      );

    if (!planted) {
      defects.push(defect);
    }
  };

  const waitUntil = (input: { readonly object: string; readonly promise: Promise<unknown> }) => {
    const settled = input.promise.then(
      () => void extended.delete(settled),
      (cause: unknown) => {
        extended.delete(settled);
        report({ source: `Work handed to waitUntil by ${input.object} failed`, cause: Cause.die(cause) });
      },
    );

    extended.set(settled, { object: input.object, since: restTurns });
  };

  /** The host's one macrotask source: the scheduler's batches and the gate's hand-overs, counted. */
  const later = (task: () => void) => {
    pendingTasks += 1;
    let ran = false;

    const handle = setImmediate(() => {
      ran = true;
      pendingTasks -= 1;
      task();
    });

    return () => {
      if (!ran) {
        ran = true;
        pendingTasks -= 1;
        clearImmediate(handle);
      }
    };
  };

  const scheduler = new Scheduler.MixedScheduler("async", later);
  const testClock = yield* TestClock.make().pipe(Effect.provideService(Scheduler.Scheduler, scheduler));
  yield* testClock.setTime(DateTime.toEpochMillis(hostEpoch));

  const untrack = (at: number) =>
    Effect.sync(() => {
      const index = deadlines.indexOf(at);

      if (index !== -1) {
        deadlines.splice(index, 1);
      }
    });

  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => testClock.currentTimeMillisUnsafe(),
    currentTimeMillis: testClock.currentTimeMillis,
    currentTimeNanosUnsafe: () => testClock.currentTimeNanosUnsafe(),
    currentTimeNanos: testClock.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => testClock.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: testClock.monotonicTimeNanos,
    sleep: (duration) =>
      Effect.suspend(() => {
        const at = testClock.currentTimeMillisUnsafe() + Duration.toMillis(duration);

        return at <= testClock.currentTimeMillisUnsafe()
          ? testClock.sleep(duration)
          : Effect.acquireUseRelease(
              Effect.sync(() => {
                deadlines.push(at);
                deadlines.sort((left, right) => left - right);
              }),
              () => testClock.sleep(duration),
              () => untrack(at),
            );
      }),
  };

  const uncounted = new Scheduler.MixedScheduler();
  const turn = Effect.yieldNow.pipe(Effect.provideService(Scheduler.Scheduler, uncounted));

  const drain = Effect.gen(function* () {
    for (let turns = 1; ; turns += 1) {
      yield* turn;

      if (pendingTasks === 0 || defects.length > 0) {
        return yield* Effect.void;
      }

      if (turns >= MAX_SETTLE_TURNS) {
        return yield* Effect.die(new Error(`The host is still busy after ${MAX_SETTLE_TURNS} macrotasks`));
      }
    }
  });

  const described = (reported: ReadonlyArray<Defect>) =>
    Array.map(reported, (defect) => `${defect.source}:\n${Cause.pretty(defect.cause)}`);

  const objectsOf = (work: Iterable<{ readonly object: string }>) =>
    Function.pipe(
      Array.fromIterable(work),
      Array.map((entry) => entry.object),
      Array.dedupe,
      Array.join(", "),
    );

  const settle = Effect.gen(function* () {
    yield* drain;
    const reported = defects.splice(0);

    if (Array.isReadonlyArrayNonEmpty(reported)) {
      return yield* Effect.die(new Error(Array.join(described(reported), "\n\n")));
    }

    return yield* Effect.void;
  });

  const advanceTo = Effect.fnUntraced(function* (input: { readonly at: DateTime.Utc }) {
    const target = DateTime.toEpochMillis(input.at);
    yield* settle;

    for (;;) {
      const [next] = deadlines;

      if (next === undefined || next > target) {
        break;
      }

      yield* testClock.setTime(next);
      yield* settle;

      if (deadlines[0] === next) {
        return yield* Effect.die(
          new Error(
            `HostClock cannot pass the sleep due at ${DateTime.formatIso(DateTime.makeUnsafe(next))}: it is still pending once the clock reached it`,
          ),
        );
      }
    }

    if (target > testClock.currentTimeMillisUnsafe()) {
      yield* testClock.setTime(target);
      yield* settle;
    }

    return yield* Effect.void;
  });

  const hostClock: HostClockService = {
    settle,
    advanceTo,
    advanceBy: (input) =>
      Effect.suspend(() =>
        advanceTo({
          at: DateTime.addDuration(DateTime.makeUnsafe(testClock.currentTimeMillisUnsafe()), input.duration),
        }),
      ),
  };

  /** Settles until the work handed to `waitUntil` settles too, and returns the pieces stuck for `MAX_SETTLE_TURNS`. */
  const toRest = Effect.gen(function* () {
    yield* drain;

    const stuck = () =>
      Function.pipe(
        Array.fromIterable(extended.values()),
        Array.filter((entry) => restTurns - entry.since >= MAX_SETTLE_TURNS),
      );

    while (extended.size > 0 && !Array.isReadonlyArrayNonEmpty(stuck())) {
      yield* drain;
      restTurns += 1;
    }

    return stuck();
  });

  /** What is still running once the host is at rest, besides the sleeps `ignoring` counts as its own. */
  const stillRunning = (ignoring: number) =>
    Array.filter(
      [
        deadlines.length > ignoring ? `${deadlines.length - ignoring} pending sleeps` : "",
        pendingTasks > 0 ? `${pendingTasks} pending tasks` : "",
        extended.size > 0 ? `waitUntil work of ${objectsOf(extended.values())}` : "",
        defects.length > 0 ? `${defects.length} unreported defects` : "",
      ],
      String.isNonEmpty,
    );

  /**
   * Runs the host to rest when its test ends, letting `waitUntil` work settle before checking for leaks.
   *
   * Lets work handed to `waitUntil` finish (such as each bridge call's scope close in
   * `alchemy/lib/Workers/DurableObjectBridge.js`), then dies if any sleep, unreported defect, held gate, running alarm
   * handler or planted fault in `unfired` is left, or if a piece of that work stays unsettled for `MAX_SETTLE_TURNS`
   * macrotasks. Each message names every one of them it found.
   */
  const ensureAtRest = Effect.fnUntraced(function* (input: {
    readonly heldGates: () => ReadonlyArray<string>;
    readonly handlers: () => ReadonlyArray<string>;
    readonly unfired: () => ReadonlyArray<string>;
  }) {
    const unsettled = yield* toRest;
    const gates = input.heldGates();
    const running = input.handlers();
    // Read after the settle above: work still in waitUntil when the case ended can fire a plant during it.
    const stillPlanted = input.unfired();

    const planted = Array.isReadonlyArrayNonEmpty(stillPlanted)
      ? [`Planted faults that never fired: ${Array.join(stillPlanted, ", ")}`]
      : [];

    if (deadlines.length > 0 || defects.length > 0 || gates.length > 0 || running.length > 0) {
      const gatesSuffix = Array.isReadonlyArrayNonEmpty(gates) ? ` (${Array.join(gates, ", ")})` : "";

      const runningSuffix = Array.isReadonlyArrayNonEmpty(running)
        ? `, ${running.length} running alarm handlers (${Array.join(running, ", ")})`
        : "";

      const named = Array.isReadonlyArrayNonEmpty(unsettled)
        ? `, ${unsettled.length} waitUntil promises unsettled after ${MAX_SETTLE_TURNS} macrotasks (${objectsOf(unsettled)})`
        : "";

      const inFlight = `The test ended with work in flight: ${deadlines.length} pending sleeps, ${pendingTasks} pending tasks, ${defects.length} unreported defects, ${gates.length} held gates${gatesSuffix}${runningSuffix}${named}`;

      return yield* Effect.die(new Error(Array.join([inFlight, ...described(defects), ...planted], "\n\n")));
    }

    const left = Array.isReadonlyArrayNonEmpty(unsettled)
      ? [`Work handed to waitUntil did not settle in ${MAX_SETTLE_TURNS} macrotasks: ${objectsOf(unsettled)}`]
      : [];

    return yield* Array.isReadonlyArrayNonEmpty([...left, ...planted])
      ? Effect.die(new Error(Array.join([...left, ...planted], "\n\n")))
      : Effect.void;
  });

  return { scheduler, clock, hostClock, later, waitUntil, report, ensureAtRest, toRest, stillRunning };
});

type HostRuntime = Effect.Success<typeof makeHost>;

const makeObjects = Effect.fnUntraced(function* (input: { readonly host: HostRuntime; readonly options: HostOptions }) {
  const { host, options } = input;
  const context = yield* Effect.context<SecureRandom.SecureRandom>();
  // The Worker's telemetry, which the bridge builds into each event (alchemy src/TelemetryRuntime.ts): the loggers of
  // the case that built the host, so a hosted object's logs reach them as an event's reach its exporters.
  const eventLoggers = Layer.succeed(Logger.CurrentLoggers, Context.get(context, Logger.CurrentLoggers));
  const alarmFibers = yield* FiberSet.make<void>();
  const run = yield* FiberSet.runtime(alarmFibers)();
  const exported = new Map<string, DurableObjectExport>();

  /** What the Worker binds, by binding name: a Durable Object namespace's class, or a Workflow. */
  const bound = new Map<string, WorkerBinding>();

  // A Workflow binding the in-process host runs nothing on: any use of it fails the call that made it.
  const noWorkflow = new Proxy(
    {},
    {
      get: (_target, method) => () => {
        throw new Error(`The in-process host runs no Workflow (${globalThis.String(method)})`);
      },
    },
  );

  // The Worker's environment holds what it binds: a native namespace for each Durable Object class, with one
  // jurisdiction for all, and each Workflow. A class declared without a binding, such as a Domain model's retiring
  // per-block class, has none, as on a fresh deploy.
  const environment = new Proxy<globalThis.Record<string, NativeNamespace>>(
    {},
    {
      get: (_target, key) => {
        const binding = Predicate.isString(key) ? bound.get(key) : undefined;

        if (binding === undefined) {
          return undefined;
        }

        return binding.kind === "workflow" ? noWorkflow : namespace(binding.className);
      },
    },
  );

  const runtimeContext = (className: string): WorkerRuntimeContextLike => ({
    Type: "Cloudflare.Worker",
    id: className,
    env: environment,
    get: () => Effect.undefined,
    set: (key) => Effect.succeed(key),
    exports: Effect.succeed({}),
    // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- WorkerRuntimeContextLike names the RPC surface `shape`
    shape: () => ({}),
  });

  const Bridge = makeDurableObjectBridge(FakeDurableObjectBase, {
    getExport: (className) => ({
      build: (pin) => {
        const found = exported.get(className);

        const build =
          found === undefined
            ? Promise.reject(new Error(`No Durable Object class ${className} is exported`))
            : Promise.resolve({
                context,
                runtimeContext: runtimeContext(className),
                export: found,
                // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- WorkerBuild names the RPC surface `shape`
                shape: () => ({}),
                telemetry: () => eventLoggers,
              });

        pin(build);

        return build;
      },
    }),
    services: (state) => Context.make(DurableObjectState, fromDurableObjectState(state)),
    rpcArgs: takeTraceContext,
  });

  const objects = new Map<string, LiveObject>();

  /** Every object's storage and alarm by id, which a restart keeps, with the class and name that address it. */
  const persisted = new Map<string, PersistedEntry>();

  /** Each object's alarm handlers started and not yet returned, which a restart or the case's end would leave running. */
  const firing = new Map<string, number>();

  const runningHandlers = () =>
    Array.filterMap([...firing], ([id, count]) => (count > 0 ? Result.succeed(id) : Result.failVoid));

  const alarms = new Map<string, Fiber.Fiber<void>>();

  const plants = new Map<string, ReadonlyArray<Plant>>();

  /** Takes the first fault planted on `id` that matches `call`, so each fires once. */
  const plantedOn = (request: {
    readonly id: string;
    readonly call: StorageCall;
    readonly write: (key: string, value: StoredLease) => void;
  }): FakeDurableObjectState.PlantedFault | undefined => {
    const planted = plants.get(request.id) ?? [];

    return Function.pipe(
      planted,
      Array.findFirstWithIndex((plant) => queueSteps[plant.step]({ queue: plant.queue, call: request.call })),
      Option.match({
        onNone: () => undefined,
        onSome: ([plant, index]) => {
          plants.set(request.id, Array.remove(planted, index));

          return plant.fault === "fail"
            ? { kind: "fail" }
            : {
                kind: plant.fault.when,
                write: () => {
                  if (plant.fault !== "fail") {
                    request.write(`${plant.queue}-lease`, plant.fault.lease);
                  }
                },
              };
        },
      }),
    );
  };

  /** The objects a test stored an undecodable lease on, whose queue dies of it by design. */
  const corruptLeases = new Set<string>();

  /** Whether all `cause` holds is Domain refusing a lease the test stored on `id` corrupt. */
  const diesOfPlantedLease = (request: { readonly id: string; readonly cause: Cause.Cause<unknown> }) =>
    corruptLeases.has(request.id) &&
    Array.isReadonlyArrayNonEmpty(request.cause.reasons) &&
    Array.every(
      request.cause.reasons,
      (reason) => Cause.isDieReason(reason) && Predicate.isTagged(reason.defect, "QueueLeaseCorrupt"),
    );

  const plantOnce = (request: { readonly id: string; readonly plant: Plant }) =>
    Effect.sync(() => void plants.set(request.id, Array.append(plants.get(request.id) ?? [], request.plant)));

  /** Runs the object's alarm at `at` on the virtual clock, in whatever instance holds the object when it fires. */
  const arm = (request: { readonly id: string; readonly at: number | undefined }) => {
    const { id, at } = request;
    alarms.get(id)?.interruptUnsafe();
    alarms.delete(id);

    if (at !== undefined) {
      alarms.set(
        id,
        run(
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            // oxlint-disable-next-line eslint/no-restricted-properties -- the native alarm waits on the host's virtual Clock, which only HostClock moves
            yield* Effect.sleep(Math.max(0, at - now));
            alarms.delete(id);
            yield* Effect.promise(() => hostedById(id).fire());
          }),
        ),
      );
    }
  };

  const object = (request: { readonly className: string; readonly name: string }) => {
    const { className, name } = request;
    const id = `${className}/${name}`;
    const existing = objects.get(id);

    if (existing !== undefined) {
      return existing.stub;
    }

    const storage = persisted.get(id)?.storage ?? FakeDurableObjectState.persistedObject();
    let events = Promise.resolve();

    const state = FakeDurableObjectState.fakeDurableObjectState(
      id,
      {
        gateDied: (cause) =>
          options.allowGateDefects === true || diesOfPlantedLease({ id, cause })
            ? undefined
            : host.report({ source: "A gated section died", cause }),
        storageFailed: (method, cause) =>
          host.report({ source: `The fake's native storage ${method} failed`, cause: Cause.die(cause) }),
        later: (task) => void host.later(task),
        waitUntil: (promise) => host.waitUntil({ object: id, promise }),
        alarmSet: (at) => arm({ id, at }),
      },
      (call) => plantedOn({ id, call, write: state.poke }),
      storage,
      name,
    );

    persisted.set(id, { className, name, storage, peek: state.peek, poke: state.poke });

    options.onObject?.({
      id,
      blockConcurrencyWhile: state.native.blockConcurrencyWhile,
      waitUntil: state.native.waitUntil,
    });

    const instance = new (Bridge(className))(state.native, environment);

    // workerd consumes the alarm as its handler starts, and the handler sets the next one.
    const fire = () => {
      firing.set(id, (firing.get(id) ?? 0) + 1);

      events = events
        .then(() => state.idle())
        .then(() => state.native.storage.deleteAlarm())
        .then(() => instance.alarm({ retryCount: 0, isRetry: false }))
        .catch((cause: unknown) => host.report({ source: "An alarm handler failed", cause: Cause.die(cause) }))
        .finally(() => {
          firing.set(id, (firing.get(id) ?? 1) - 1);
        });

      return events;
    };

    // A call waits for the object's input gate only, never for its running alarm handler, as on workerd: a delivery may
    // call its own object, as the erasure's unlisting calls the CaseErasure policy from that policy's own delivery.
    const stub = new Proxy(
      {},
      {
        get: (_target, method) =>
          Predicate.isString(method) && method !== "then"
            ? (...args: ReadonlyArray<unknown>) =>
                state
                  .idle()
                  .then(() => instance[method](...structuredClone(args)))
                  .then((result) => structuredClone(result))
            : undefined,
      },
    );

    objects.set(id, { stub, gateHeld: state.gateHeld, fire });

    return stub;
  };

  /** The live object `id` names, made from its stored class and name when the process has none yet. */
  const hostedById = (id: string) => {
    const found = objects.get(id);

    if (found !== undefined) {
      return found;
    }

    const stored = persisted.get(id);

    if (stored === undefined) {
      throw new Error(`No hosted object ${id}`);
    }

    object({ className: stored.className, name: stored.name });
    const made = objects.get(id);

    if (made === undefined) {
      throw new Error(`The host made no object ${id}`);
    }

    return made;
  };

  const namespace = (className: string): NativeNamespace => {
    const native = { getByName: (name: string) => object({ className, name }), jurisdiction: () => native };

    return native;
  };

  yield* Effect.addFinalizer(() =>
    FiberSet.clear(alarmFibers).pipe(
      Effect.andThen(
        Effect.suspend(() =>
          host.ensureAtRest({
            heldGates,
            handlers: runningHandlers,
            unfired: () =>
              Array.flatMap([...plants], ([id, planted]) =>
                Array.map(planted, (plant) => `${id} ${plant.queue} ${plant.step}`),
              ),
          }),
        ),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          for (const entry of persisted.values()) {
            entry.storage.db.close();
          }
        }),
      ),
    ),
  );

  const decodeLease = Schema.decodeUnknownEffect(StoredLease);
  const decodeDrains = Schema.decodeUnknownEffect(Schema.Array(DrainRow));

  const decodeSeq = Schema.decodeUnknownEffect(Schema.FiniteFromString);

  /** The seq a stored key ends with, after its last colon. */
  const seqOf = (key: string) => {
    const unnamed = Effect.die(new Error(`The stored key ${key} names no seq`));

    return Function.pipe(
      key,
      String.lastIndexOf(":"),
      Effect.fromOption,
      Effect.flatMap((colon) =>
        Function.pipe(
          key,
          String.slice(colon + 1),
          decodeSeq,
          Effect.map((seq) => ({ head: Function.pipe(key, String.slice(0, colon)), seq })),
        ),
      ),
      Effect.catch(() => unnamed),
    );
  };

  const seenOf = (key: string) =>
    seqOf(key).pipe(
      Effect.map((parsed) => ({ source: Function.pipe(parsed.head, String.slice("seen:".length)), seq: parsed.seq })),
    );

  const rowOf = (key: string) => seqOf(key).pipe(Effect.map((parsed) => parsed.seq));

  const keysAfter = (request: { readonly peek: FakeState["peek"]; readonly prefix: string }) =>
    Array.fromIterable(request.peek.entries(request.prefix).keys());

  const hostedObject = (id: string) =>
    Effect.suspend(() => {
      const hosted = persisted.get(id);

      return hosted === undefined ? Effect.die(new Error(`No hosted object ${id}`)) : Effect.succeed(hosted);
    });

  const heldGates = () =>
    Array.filterMap([...objects], ([id, entry]) => (entry.gateHeld() ? Result.succeed(id) : Result.failVoid));

  const hostProcess: HostProcessService = {
    restart: Effect.gen(function* () {
      yield* host.hostClock.settle;
      yield* host.toRest;

      const running = [
        ...host.stillRunning(alarms.size),
        ...Array.map(runningHandlers(), (id) => `the alarm handler of ${id}`),
        ...Array.map(heldGates(), (id) => `the held gate of ${id}`),
      ];

      if (Array.isReadonlyArrayNonEmpty(running)) {
        return yield* Effect.die(
          new Error(`HostProcess cannot restart while work is in flight: ${Array.join(running, ", ")}`),
        );
      }

      yield* FiberSet.clear(alarmFibers);
      alarms.clear();
      objects.clear();

      for (const [id, entry] of persisted) {
        arm({ id, at: entry.storage.alarm });
      }

      return yield* Effect.void;
    }),
  };

  const queues: HostQueuesService = {
    queueOf: Effect.fnUntraced(function* (request) {
      const hosted = yield* hostedObject(request.object);
      const { peek } = hosted;
      const stored = peek.read(`${request.queue}-lease`);
      const lease = yield* stored === undefined ? Effect.succeed(null) : decodeLease(stored).pipe(Effect.orDie);

      const scheduled = Array.isReadonlyArrayNonEmpty(
        peek.rows("SELECT name FROM sqlite_master WHERE name = 'alchemy_alarm_callbacks'"),
      );

      const drains = yield* decodeDrains(
        scheduled
          ? peek.rows(
              "SELECT version, run_at AS runAt, retry_at AS retryAt, attempts FROM alchemy_alarm_callbacks WHERE callback = ?",
              `domain:${request.queue}`,
            )
          : [],
      ).pipe(Effect.orDie);

      const seen = yield* Effect.forEach(
        request.queue === "inbox" ? keysAfter({ peek, prefix: "seen:" }) : [],
        seenOf,
        { concurrency: 1 },
      );

      const rows = yield* Effect.forEach(keysAfter({ peek, prefix: `${request.queue}:` }), rowOf, { concurrency: 1 });

      return {
        lease,
        alarm: hosted.storage.alarm ?? null,
        drains,
        rows,
        seen,
      };
    }),
    writeLease: (request) =>
      hostedObject(request.object).pipe(
        Effect.map((hosted) => {
          if (Predicate.isString(request.lease)) {
            corruptLeases.add(request.object);
          }

          hosted.poke(`${request.queue}-lease`, request.lease);
        }),
      ),
    writeKey: (request) =>
      hostedObject(request.object).pipe(
        Effect.map((hosted) => {
          hosted.poke(request.key, request.value);
        }),
      ),
    failOnce: (request) =>
      plantOnce({ id: request.object, plant: { queue: request.queue, step: request.step, fault: "fail" } }),
    writeLeaseOnce: (request) =>
      Effect.sync(() => (Predicate.isString(request.lease) ? void corruptLeases.add(request.object) : undefined)).pipe(
        Effect.andThen(
          plantOnce({
            id: request.object,
            plant: {
              queue: request.queue,
              step: request.step,
              fault: { when: request.when, lease: request.lease },
            },
          }),
        ),
      ),
  };

  // The Worker in its runtime phase: `export` registers each class the model declares.
  const worker = {
    Type: "Cloudflare.Worker",
    LogicalId: "InProcessWorker",
    workerName: "in-process",
    bind: () => (request: { readonly bindings: ReadonlyArray<WorkerBindingSpec> }) =>
      Effect.sync(() => {
        for (const binding of request.bindings) {
          if (binding.type === "durable_object_namespace") {
            bound.set(binding.name, { kind: "durableObject", className: binding.className ?? binding.name });
          } else if (binding.type === "workflow") {
            bound.set(binding.name, { kind: "workflow" });
          }
        }
      }),
    export: (className: string, value: DurableObjectExport) => Effect.sync(() => void exported.set(className, value)),
    durableObjectNamespaces: { pipe: () => undefined },
  };

  return Context.make(WorkerEnvironment, environment).pipe(
    Context.add(HostQueues, queues),
    Context.add(HostProcess, hostProcess),
    // SAFETY: at runtime Alchemy reads only bind, export and durableObjectNamespaces of the Worker on its Durable Object declare path (@alchemy.run/cloudflare/src/Workers/DurableObject.ts), workerName in Domain's backfill (@alchemy.run/domain/src/Cloudflare/index.ts) and bind, export and workerName on its Workflow declare path (@alchemy.run/cloudflare/src/Workflows/Workflow.ts), which the guard test pins.
    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- Cloudflare.Worker is a deploy Resource with dozens of attributes this runtime fake does not have
    Context.add(WorkerSelf, worker as unknown as Worker),
    Context.add(StackContext, { name: "in-process", stage: "test", resources: {}, bindings: {}, actions: {} }),
    Context.add(DomainCloudflare.Providers, { kind: "ProviderCollection", get: () => undefined, providers: {} }),
  );
});

/**
 * Sets Alchemy's runtime flag for the host's lifetime and restores it on release.
 *
 * Every bundle folds `__ALCHEMY_RUNTIME__` to `true` (`alchemy/src/Bundle/Bundle.ts`). Domain's Cloudflare host reads
 * it to declare only the old per-block classes the Worker still binds (`@alchemy.run/domain/src/Cloudflare/DomainClass.ts`);
 * unset, it declares them all and dies on the first, which a fresh Worker does not bind.
 */
const runtimePhase = Effect.acquireRelease(
  Effect.sync(() => {
    const before = globalThis.__ALCHEMY_RUNTIME__;
    globalThis.__ALCHEMY_RUNTIME__ = true;

    return before;
  }),
  (before) =>
    Effect.sync(() => {
      globalThis.__ALCHEMY_RUNTIME__ = before;
    }),
);

const layerHostWith = (options: HostOptions) =>
  Effect.gen(function* () {
    yield* runtimePhase;
    const host = yield* makeHost;

    const base = Layer.mergeAll(
      Layer.succeed(Clock.Clock, host.clock),
      Layer.succeed(Scheduler.Scheduler, host.scheduler),
      Layer.succeed(HostClock, host.hostClock),
      SecureRandom.layerWebCrypto,
      ConfigProvider.layerAdd(ConfigProvider.fromUnknown({ ALCHEMY_PHASE: "runtime" })),
    );

    return Layer.effectContext(makeObjects({ host, options })).pipe(Layer.provideMerge(base));
  }).pipe(Layer.unwrap);

/**
 * In-process Cloudflare host layer without a Domain platform.
 *
 * Provides hosted objects, storage and alarms, `HostClock`, `HostQueues`, `HostProcess`, `Clock`, and `Scheduler`.
 * Build it once and provide {@link layerPlatform} to each composition that runs on it, to run two compositions over
 * one storage across a {@link HostProcess} restart.
 */
export const layerHost = layerHostWith({});

/**
 * Domain platform layer shipped by both Onboarding entries (`onboardingPlatform`).
 *
 * Each build of it on one host is one process's platform; a composition built with it exports its classes to the host.
 */
export const layerPlatform = OnboardingPlatform.onboardingPlatform;

/**
 * Hosted in-process Domain platform layer configured with test host options.
 *
 * Runs `onboardingPlatform` in this process using Alchemy's workerd Durable Object bridge, Cloudflare's state wrapper,
 * and its production alarm scheduler over a fake native state on SQLite. Virtual time drives every alarm and sleep via
 * `HostClock`, and `Clock` and `Scheduler` are provided so compositions and tests run inside it.
 */
export const layerWith = (options: HostOptions) => layerPlatform.pipe(Layer.provideMerge(layerHostWith(options)));

/** Default in-process Domain platform layer with no host options. */
export const layer = layerWith({});
