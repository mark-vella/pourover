/* oxlint-disable effecttsgo/global-date -- the native storage shims (transaction, get) and the Promise-chained outbox snapshots run inside workerd storage callbacks, outside any Effect fiber, and record wall-clock instants the test compares with the alarm pass */
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Array from "effect/Array";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import {
  type AggregateKit,
  type Delivery,
  type HandleInput,
  Platform,
  type PolicyStore,
} from "@alchemy.run/domain/Platform";

import { AccountCaseAlertLive } from "@pourover/backend/onboarding/AccountCaseAlert";
import { HostedCaseStore } from "@pourover/backend/onboarding/CaseStore";
import { composeOnboarding } from "@pourover/backend/onboarding/composeOnboarding";
import { CookieActorLookup } from "@pourover/backend/test/support/CookieActorLookup";
import { AccountStatus } from "@pourover/onboarding/AccountStatus.external";
import { accountCaseTimings } from "@pourover/onboarding/Client/AccountCase";
import { DeliveryDeadline } from "@pourover/onboarding/Client/DeliveryDeadline";
import { ReminderMail } from "@pourover/onboarding/Client/ReminderMail.external";
import { ReminderOffsets } from "@pourover/onboarding/Client/ReminderOffsets";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";

import { aggregateStateRoute } from "../onboardingState.ts";

export const QUEUE_FAULTS = "QUEUE_FAULTS";

export const lostAnswerUser = "u-lost-answer";

export const endedPassUser = "u-ended-pass";

type NativeState = Cloudflare.DurableObjectState["Service"]["raw"];

type NativeStorage = NativeState["storage"];

type CallbackRow = { readonly callback: string; readonly version: string; readonly runAt: number };

type OutboxSnapshot = {
  readonly at: number;
  readonly rows: ReadonlyArray<string>;
  readonly receipts: number;
  readonly lease: unknown;
  readonly callbacks: ReadonlyArray<CallbackRow>;
  readonly alarm: number | null;
};

type InboxSnapshot = {
  readonly rows: ReadonlyArray<string>;
  readonly seen: ReadonlyArray<string>;
  readonly lease: unknown;
};

type Write = { readonly startedAt: number; readonly held: boolean; readonly inbox: InboxSnapshot };

type Receive = {
  readonly at: number;
  readonly seq: number;
  readonly answer: "lost" | "returned";
  readonly outbox: OutboxSnapshot;
};

const alarmStatements = [
  ["insert", "INSERT INTO alchemy_alarm_callbacks"],
  ["update", "UPDATE alchemy_alarm_callbacks"],
  ["delete", "DELETE FROM alchemy_alarm_callbacks"],
] as const;

type AlarmStatement = (typeof alarmStatements)[number][0];

const alarmStatementOf = (query: string) =>
  Function.pipe(
    Array.findFirst(alarmStatements, ([, text]) => String.includes(text)(query)),
    Option.map(([statement]) => statement),
  );

const isCallbackName = (binding: unknown): binding is string =>
  Predicate.isString(binding) && String.startsWith("domain:")(binding);

type EndedPass = {
  readonly armedAt: number;
  readonly foreignUntil: number;
  commitAt: number | null;
  callbacksAtCommit: ReadonlyArray<CallbackRow>;
  passEndedAt: number | null;
  jobRowWrite: { readonly statement: AlarmStatement; readonly inThePassEndingTransaction: boolean } | null;
  leaseRead: {
    readonly calledAt: number;
    readonly calledInThePass: boolean;
    returnedAt: number | null;
    returnedAfterThePass: boolean;
    value: unknown;
  } | null;
  readonly transactionsAfterPass: globalThis.Array<{
    readonly at: number;
    outcome: "pending" | "committed" | "rejected";
  }>;
  readonly alarmWritesAfterPass: globalThis.Array<{
    readonly at: number;
    readonly statement: AlarmStatement;
    readonly callback: string;
  }>;
  after: OutboxSnapshot | null;
};

// workerd runs the Worker and its Durable Objects in one isolate locally (see redelivery/worker.ts), so these record
// every call this process makes, and a new process starts with none.
let boot: string | undefined;

const bootId = Effect.gen(function* () {
  if (boot === undefined) {
    const random = yield* SecureRandom.SecureRandom;

    boot = yield* random.uuidV4();
  }

  return boot;
});

const writes: Record<string, globalThis.Array<Write>> = {};

const receives: Record<string, globalThis.Array<Receive>> = {};

const completions: Record<string, OutboxSnapshot> = {};

let endedPass: EndedPass | null = null;

const isCommand = (input: HandleInput, userId: string, tag: string) =>
  input.id === userId && Predicate.isObject(input.command) && input.command._tag === tag;

const callbackRows = (native: NativeStorage) =>
  Array.map(
    native.sql
      .exec<{ callback: string; version: string; run_at: number }>(
        "SELECT callback, version, run_at FROM alchemy_alarm_callbacks",
      )
      .toArray(),
    (row) => ({ callback: row.callback, version: row.version, runAt: row.run_at }),
  );

const outboxOf = (native: NativeStorage, get: NativeStorage["get"]) =>
  Promise.all([native.list({ prefix: "outbox:" }), native.list({ prefix: "receipt:" }), get("outbox-lease")]).then(
    ([rows, receipts, lease]) =>
      native.getAlarm().then((alarm): OutboxSnapshot => ({
        at: Date.now(),
        rows: Array.fromIterable(rows.keys()),
        receipts: receipts.size,
        lease: lease ?? null,
        callbacks: callbackRows(native),
        alarm,
      })),
  );

const nativeState = Effect.flatMap(Effect.serviceOption(Cloudflare.DurableObjectState), (state) =>
  Option.match(state, {
    onNone: () => Effect.die(new Error("The fixture ran outside a Durable Object")),
    onSome: Effect.succeed,
  }),
);

// The kick after a scheduled command's commit runs in the alarm pass that sent the command, because `state.waitUntil`
// keeps the caller's context. The pinned dispatcher calls its post-handler transaction only after `Effect.ensuring` has
// marked that pass inactive (`dispatchAlarmCallbacks` in alchemy src/Workers/Workerd/AlarmCallback.ts).
const holdKickPastItsPass = Effect.fnUntraced(function* (state: Cloudflare.DurableObjectState["Service"]) {
  const runtime = yield* Effect.serviceOption(RuntimeContext);

  if (Option.isNone(runtime)) {
    return yield* Effect.die(new Error("The scheduled command ran without its runtime context"));
  }

  const native = state.raw.storage;
  const get = native.get.bind(native);
  const transaction = native.transaction.bind(native);
  const exec = native.sql.exec.bind(native.sql);
  const armedAt = yield* Clock.currentTimeMillis;

  const record: EndedPass = {
    armedAt,
    foreignUntil: armedAt + 15_000,
    commitAt: null,
    callbacksAtCommit: [],
    passEndedAt: null,
    jobRowWrite: null,
    leaseRead: null,
    transactionsAfterPass: [],
    alarmWritesAfterPass: [],
    after: null,
  };

  endedPass = record;

  let endPass: () => void = () => undefined;

  // oxlint-disable-next-line effecttsgo/new-promise -- heldLeaseRead is a shim of the native storage get, which returns a Promise; this one gates it until the alarm pass ends
  const ended = new Promise<void>((resolve) => {
    endPass = resolve;
  });

  yield* Effect.promise(() => native.put("outbox-lease", record.foreignUntil));

  let passEndingTransactionRuns = false;

  const observedTransaction = (closure: Parameters<NativeStorage["transaction"]>[0]) => {
    if (record.commitAt === null) {
      return transaction(closure).then((committed) => {
        record.commitAt = Date.now();
        record.callbacksAtCommit = callbackRows(native);

        return committed;
      });
    }

    // The dispatcher calls its post-handler transaction only after `Effect.ensuring` has marked the pass inactive
    // (`AlarmCallback.ts:508-511`, `:526`, `:544` in repos/alchemy/packages/alchemy/src/Workers/Workerd), so its call
    // ends the pass. The held lease read is released at the call, not when the transaction writes: the kick holds the
    // object's exclusive section while it waits, and the dispatcher's write waits for that section.
    const endsThePass = record.passEndedAt === null;

    if (endsThePass) {
      record.passEndedAt = Date.now();
      endPass();
    }

    const call: EndedPass["transactionsAfterPass"][number] = { at: Date.now(), outcome: "pending" };
    record.transactionsAfterPass.push(call);

    const settled = transaction((txn) => {
      passEndingTransactionRuns = endsThePass;

      return Promise.resolve(closure(txn)).finally(() => {
        passEndingTransactionRuns = false;
      });
    });

    settled.then(
      () => {
        call.outcome = "committed";
      },
      () => {
        call.outcome = "rejected";
      },
    );

    return settled;
  };

  // Other work on this object can call a transaction right after the commit too, such as the ClientProgress View's
  // catch-up run reading this instance, which this case's first command starts. The job's own row write tells
  // whether the transaction that ended the pass was the dispatcher's, and the alarm table's writes after it whether
  // the kick scheduled anything.
  const observedExec = (query: string, ...bindings: globalThis.Array<unknown>) => {
    const statement = alarmStatementOf(query);

    if (record.passEndedAt !== null && record.after === null && Option.isSome(statement)) {
      const callback = Option.getOrElse(Array.findFirst(bindings, isCallbackName), () => "unnamed");

      if (record.jobRowWrite === null && callback === "domain:schedule" && statement.value !== "insert") {
        record.jobRowWrite = { statement: statement.value, inThePassEndingTransaction: passEndingTransactionRuns };
      } else {
        record.alarmWritesAfterPass.push({ at: Date.now(), statement: statement.value, callback });
      }
    }

    return exec(query, ...bindings);
  };

  const heldLeaseRead = (key: string) => {
    if (key !== "outbox-lease" || record.leaseRead !== null) {
      return get(key);
    }

    const read: NonNullable<EndedPass["leaseRead"]> = {
      calledAt: Date.now(),
      calledInThePass: record.passEndedAt === null,
      returnedAt: null,
      returnedAfterThePass: false,
      value: null,
    };

    record.leaseRead = read;

    return ended
      .then(() => get(key))
      .then((value) => {
        read.returnedAt = Date.now();
        read.returnedAfterThePass = record.passEndedAt !== null;
        read.value = value ?? null;

        return value;
      });
  };

  yield* Effect.sync(() => {
    Object.defineProperty(native, "transaction", { configurable: true, value: observedTransaction });
    Object.defineProperty(native, "get", { configurable: true, value: heldLeaseRead });
    Object.defineProperty(native.sql, "exec", { configurable: true, value: observedExec });
  });

  const observeAfterThePass = Effect.gen(function* () {
    yield* Effect.promise(() => ended);
    yield* Effect.sleep("1 second");

    yield* Effect.sync(() => {
      Reflect.deleteProperty(native, "get");
      Reflect.deleteProperty(native, "transaction");
      Reflect.deleteProperty(native.sql, "exec");
    });

    record.after = yield* Effect.promise(() => outboxOf(native, get));
  });

  return yield* state.waitUntil(observeAfterThePass).pipe(Effect.provideService(RuntimeContext, runtime.value));
});

const observedHandle = (kit: AggregateKit) => (input: HandleInput) =>
  Effect.gen(function* () {
    if (isCommand(input, endedPassUser, "RemindClient") && endedPass === null) {
      const state = yield* nativeState;
      yield* holdKickPastItsPass(state);
    }

    if (isCommand(input, lostAnswerUser, "CompleteOnboarding")) {
      const state = yield* nativeState;
      const native = state.raw.storage;
      completions[lostAnswerUser] = yield* Effect.promise(() => outboxOf(native, native.get.bind(native)));
    }

    return yield* kit.handle(input);
  });

const isLostAnswerDelivery = (delivery: Delivery) =>
  delivery.target.name === "AccountWrite" &&
  delivery.tag === "OnboardingSubmitted" &&
  String.endsWith(`/${lostAnswerUser}`)(delivery.source);

// The aggregate's outbox calls this store from the aggregate's own object (`deliver` in @alchemy.run/domain
// src/Model.ts, `queue("outbox", kit.deliver)` in @alchemy.run/domain src/DurableObjects.ts).
const losingReceive = (store: PolicyStore, faults: boolean) => (delivery: Delivery) =>
  Effect.gen(function* () {
    if (!faults || !isLostAnswerDelivery(delivery)) {
      return yield* store.receive(delivery);
    }

    yield* store.receive(delivery);

    const state = yield* nativeState;
    const native = state.raw.storage;
    const outbox = yield* Effect.promise(() => outboxOf(native, native.get.bind(native)));
    const recorded = (receives[lostAnswerUser] ??= []);
    const answer = recorded.length === 0 ? "lost" : "returned";
    recorded.push({ at: outbox.at, seq: delivery.seq, answer, outbox });

    return yield* answer === "lost"
      ? Effect.die(new Error("fixture: the policy committed this delivery and its answer was lost"))
      : Effect.void;
  });

const faultsEnabled = Config.option(Config.schema(Schema.Literal("on"), QUEUE_FAULTS)).pipe(Config.map(Option.isSome));

const FaultyPlatform = Layer.effect(
  Platform,
  Effect.gen(function* () {
    const platform = yield* Platform;
    const faults = yield* faultsEnabled;

    return Platform.of({
      ...platform,
      model: (model) =>
        Effect.map(platform.model(model), (host) => ({
          ...host,
          aggregate: (aggregate, kit) => host.aggregate(aggregate, { ...kit, handle: observedHandle(kit) }),
          policy: (policy, kit) =>
            Effect.map(host.policy(policy, kit), (store) => ({ receive: losingReceive(store, faults) })),
        })),
    });
  }),
);

const policyInbox = Effect.gen(function* () {
  const state = yield* nativeState;
  const native = state.raw.storage;

  const [rows, seen, lease] = yield* Effect.promise(() =>
    Promise.all([native.list({ prefix: "inbox:" }), native.list({ prefix: "seen:" }), native.get("inbox-lease")]),
  );

  return { rows: Array.fromIterable(rows.keys()), seen: Array.fromIterable(seen.keys()), lease: lease ?? null };
});

const HoldingAccountStatus = Layer.unwrap(
  Effect.gen(function* () {
    const faults = yield* faultsEnabled;

    return AccountStatus.toLayer(
      Effect.succeed({
        deleteAuthUser: () => Effect.die("this fixture deletes no account"),
        markOnboarded: Effect.fnUntraced(function* ({ userId }) {
          const startedAt = yield* Clock.currentTimeMillis;
          const inbox = yield* policyInbox;
          const held = faults && userId === lostAnswerUser;
          (writes[userId] ??= []).push({ startedAt, held, inbox });

          return yield* held ? Effect.never : Effect.void;
        }),
      }),
    );
  }),
);

const SilentReminderMail = ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void }));

const ShortReminderOffsets = Layer.succeed(ReminderOffsets, {
  reminders: { "12h": Duration.seconds(2), "1w": Duration.hours(1), "1m": Duration.hours(2) },
  churnGrace: Duration.hours(1),
  expireAfterChurn: Option.none(),
});

// AccountWrite ends a delivery at DeliveryDeadline, 50 s. The held write stands for one that never answers until
// workerd replaces this process, and a slow host has taken 55 s to start the replacement, so it is raised here.
const OutlastingDeliveries = Layer.succeed(DeliveryDeadline, Duration.minutes(5));

const QueueFaultsLive = composeOnboarding("retry", accountCaseTimings).pipe(
  Layer.provide(
    Layer.mergeAll(
      CookieActorLookup,
      HoldingAccountStatus,
      SilentReminderMail,
      ShortReminderOffsets,
      HostedCaseStore,
      AccountCaseAlertLive,
      OutlastingDeliveries,
    ),
  ),
  Layer.provide(FaultyPlatform),
  Layer.provide(DomainCloudflare.layerDurableObjects()),
);

export default class QueueFaultsWorker extends Cloudflare.Worker<QueueFaultsWorker>()(
  "OnboardingQueueFaults",
  { main: import.meta.url },
  Effect.gen(function* () {
    const api = yield* ClientOnboardingApi;
    const aggregateState = yield* aggregateStateRoute;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;

        const { pathname } = new URL(request.url, "http://localhost");

        const served = yield* aggregateState(pathname);

        if (Option.isSome(served)) {
          return served.value;
        }

        if (pathname === "/records") {
          const bootOfThisProcess = yield* bootId;

          return yield* HttpServerResponse.json({
            boot: bootOfThisProcess,
            writes,
            receives,
            completions,
            endedPass,
          });
        }

        return yield* api.fetch;
      }),
    };
  }).pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the fixture Worker is its own runtime entry point.
    Effect.provide(QueueFaultsLive),
  ),
) {}
