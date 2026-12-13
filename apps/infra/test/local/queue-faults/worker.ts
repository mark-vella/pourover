/* oxlint-disable effecttsgo/global-date -- the Promise-chained outbox snapshots run inside workerd storage callbacks, outside any Effect fiber, and record the wall-clock instants the test compares */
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

/** Binding name toggling fault injection in the local queue-faults fixture Worker. */
export const QUEUE_FAULTS = "QUEUE_FAULTS";

/** Synthetic user ID targeted by the lost-answer queue fault injection. */
export const lostAnswerUser = "u-lost-answer";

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

const isCommand = (input: HandleInput, userId: string, tag: string) =>
  input.id === userId && Predicate.isObject(input.command) && input.command._tag === tag;

const nativeState = Effect.flatMap(Effect.serviceOption(Cloudflare.DurableObjectState), (maybeState) =>
  Option.match(maybeState, {
    onNone: () => Effect.die(new Error("The fixture ran outside a Durable Object")),
    onSome: Effect.succeed,
  }),
);

const readOutbox = Effect.gen(function* () {
  const state = yield* nativeState;
  const native = state.raw.storage;
  const get = native.get.bind(native);

  const callbackRows = () =>
    Array.map(
      native.sql
        .exec<{ callback: string; version: string; run_at: number }>(
          "SELECT callback, version, run_at FROM alchemy_alarm_callbacks",
        )
        .toArray(),
      (row) => ({ callback: row.callback, version: row.version, runAt: row.run_at }),
    );

  return yield* Effect.promise(() =>
    Promise.all([native.list({ prefix: "outbox:" }), native.list({ prefix: "receipt:" }), get("outbox-lease")]).then(
      ([rows, receipts, lease]) =>
        native.getAlarm().then((alarm): OutboxSnapshot => ({
          at: Date.now(),
          rows: Array.fromIterable(rows.keys()),
          receipts: receipts.size,
          lease: lease ?? null,
          callbacks: callbackRows(),
          alarm,
        })),
    ),
  );
});

const observedHandle = (kit: AggregateKit) => (input: HandleInput) =>
  Effect.gen(function* () {
    if (isCommand(input, lostAnswerUser, "CompleteOnboarding")) {
      completions[lostAnswerUser] = yield* readOutbox;
    }

    return yield* kit.handle(input);
  });

const isLostAnswerDelivery = (delivery: Delivery) =>
  delivery.target.name === "AccountWrite" &&
  delivery.tag === "OnboardingSubmitted" &&
  Function.pipe(delivery.source, String.endsWith(`/${lostAnswerUser}`));

// The aggregate's outbox calls this store from the aggregate's own object (`deliver` in @alchemy.run/domain
// src/Model.ts, `queue("outbox", kit.deliver)` in @alchemy.run/domain src/DurableObjects.ts).
const losingReceive = (store: PolicyStore, faults: boolean) => (delivery: Delivery) =>
  Effect.gen(function* () {
    if (!faults || !isLostAnswerDelivery(delivery)) {
      return yield* store.receive(delivery);
    }

    yield* store.receive(delivery);

    const outbox = yield* readOutbox;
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
        markOnboarded: Effect.fnUntraced(function* (input) {
          const startedAt = yield* Clock.currentTimeMillis;
          const inbox = yield* policyInbox;
          const held = faults && input.userId === lostAnswerUser;
          (writes[input.userId] ??= []).push({ startedAt, held, inbox });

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

/** Local fixture Worker injecting lost-answer queue delivery faults into the Onboarding domain. */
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

        const maybeServed = yield* aggregateState(pathname);

        if (Option.isSome(maybeServed)) {
          return maybeServed.value;
        }

        if (pathname === "/records") {
          const bootOfThisProcess = yield* bootId;

          return yield* HttpServerResponse.json({
            boot: bootOfThisProcess,
            writes,
            receives,
            completions,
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
