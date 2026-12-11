import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Array from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";

import { AccountCaseAlertLive } from "@pourover/backend/onboarding/AccountCaseAlert";
import { HostedCaseStore } from "@pourover/backend/onboarding/CaseStore";
import { composeOnboarding } from "@pourover/backend/onboarding/composeOnboarding";
import { CookieActorLookup } from "@pourover/backend/test/support/CookieActorLookup";
import { AccountStatus, AccountUpdateFailed } from "@pourover/onboarding/AccountStatus.external";
import { accountCaseTimings } from "@pourover/onboarding/Client/AccountCase";
import { ReminderMail } from "@pourover/onboarding/Client/ReminderMail.external";
import { ReminderOffsets } from "@pourover/onboarding/Client/ReminderOffsets";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";

import { aggregateStateRoute } from "../onboardingState.ts";

// The policy's `domain:inbox` callback row when an attempt starts. The alarm dispatcher claims a due row by raising
// its `attempts` before it runs the drain (alchemy src/Workers/Workerd/AlarmCallback.ts:474-500), and since beta.88 a
// queue drains only from that callback, so 1 is the first claim and 2 the first retry.
type DeliveryPath = { readonly attempts: number; readonly runAt: number } | null;

type Attempt = {
  readonly startedAt: number;
  readonly endedAt: number;
  readonly outcome: "failed" | "ok";
  readonly path: DeliveryPath;
};

// Timers do not fire inside blockConcurrencyWhile, so a hung receive ends only when workerd resets the instance
// (measured on workerd 1.20261012.1).
type Injection = "receive hangs until reset" | "crash after the next receive commits";

type Step = {
  readonly holdFor: number;
  readonly outcome: "failed" | "ok";
  readonly inject?: Injection | undefined;
  readonly observeAfter?: ReadonlyArray<number> | undefined;
};

const failAtOnce: Step = { holdFor: 0, outcome: "failed" };

const succeedAtOnce: Step = { holdFor: 0, outcome: "ok" };

const scripts = new Map<string, ReadonlyArray<Step>>([
  ["u-fast", [failAtOnce, failAtOnce]],
  [
    "u-outbox-overlap",
    [
      { holdFor: 3_000, outcome: "failed", inject: "receive hangs until reset" },
      { ...succeedAtOnce, observeAfter: [30_000] },
    ],
  ],
  [
    "u-crash-staged",
    [
      { ...failAtOnce, inject: "crash after the next receive commits" },
      { ...succeedAtOnce, observeAfter: [1_000] },
    ],
  ],
]);

// workerd runs the Worker and its Durable Objects in one isolate locally, so this records every attempt.
const attempts: Record<string, globalThis.Array<Attempt>> = {};

const stepsTaken: Record<string, number> = {};

type QueueSnapshot = {
  readonly attempt: number;
  readonly label: string;
  readonly at: number;
  readonly object: string;
  readonly rows: ReadonlyArray<string>;
  readonly seen: ReadonlyArray<string>;
};

const plain = new Set(["u-fast"]);

// The cases that name each attempt's delivery path. Every other user records `path: null`, so its policy object sees
// no read it did not see before.
const pathed = new Set(["u-fast"]);

const snapshots: Record<string, globalThis.Array<QueueSnapshot>> = {};

type Injected = {
  readonly injection: Injection;
  readonly installedAt: number;
  firedAt: number | null;
};

const injections: Record<string, globalThis.Array<Injected>> = {};

const queueObserver = Effect.fnUntraced(function* (userId: string, attempt: number) {
  const maybeState = yield* Effect.serviceOption(Cloudflare.DurableObjectState);
  const maybeRuntime = yield* Effect.serviceOption(RuntimeContext);

  if (Option.isNone(maybeState) || Option.isNone(maybeRuntime)) {
    return yield* Effect.die(new Error("The adapter ran without its policy's Durable Object state"));
  }

  const { storage, id, raw: instance } = maybeState.value;

  const snapshot = Effect.fnUntraced(
    function* (label: string) {
      const at = yield* Clock.currentTimeMillis;
      const rows = yield* storage.list({ prefix: "inbox:" });
      const seen = yield* storage.list({ prefix: "seen:" });

      (snapshots[userId] ??= []).push({
        attempt,
        label,
        at,
        object: id.toString(),
        rows: [...rows.keys()],
        seen: [...seen.keys()],
      });
    },
    Effect.provideService(RuntimeContext, maybeRuntime.value),
  );

  const path: Effect.Effect<DeliveryPath> = Effect.gen(function* () {
    const cursor = yield* storage.sql.exec<{ run_at: number; attempts: number }>(
      "SELECT run_at, attempts FROM alchemy_alarm_callbacks WHERE callback = 'domain:inbox'",
    );

    const rows = yield* cursor.toArray();

    return Option.match(Array.head(rows), {
      onNone: () => null,
      onSome: (row) => ({ attempts: row.attempts, runAt: row.run_at }),
    });
  }).pipe(Effect.provideService(RuntimeContext, maybeRuntime.value));

  const keepAliveFor = (effect: Effect.Effect<void>) =>
    maybeState.value.waitUntil(effect).pipe(Effect.provideService(RuntimeContext, maybeRuntime.value));

  const injectOnce = Effect.fnUntraced(function* (injection: Injection) {
    const native = instance.storage;
    const installedAt = yield* Clock.currentTimeMillis;
    const record: Injected = { injection, installedAt, firedAt: null };

    (injections[userId] ??= []).push(record);

    const fired = (property: "transaction") => {
      Reflect.deleteProperty(native, property);
      // oxlint-disable-next-line effecttsgo/global-date -- fired runs inside the native storage shims (transaction), which workerd calls outside any Effect fiber
      record.firedAt = Date.now();
    };

    const transaction = native.transaction.bind(native);

    const hangingReceive = () => {
      fired("transaction");

      // oxlint-disable-next-line effecttsgo/new-promise -- the shimmed native storage transaction must return a Promise, and this one never settles so the receive hangs
      return new Promise<never>(() => {});
    };

    const crashAfterCommit: typeof transaction = (closure) =>
      transaction(closure).then((committed) => {
        fired("transaction");
        instance.abort("fixture: crash after the receive committed, before its kick");

        return committed;
      });

    const overrides = {
      "receive hangs until reset": ["transaction", { value: hangingReceive }],
      "crash after the next receive commits": ["transaction", { value: crashAfterCommit }],
    } satisfies Record<Injection, readonly ["transaction", PropertyDescriptor]>;

    const [property, descriptor] = overrides[injection];

    yield* Effect.sync(() => Object.defineProperty(native, property, { configurable: true, ...descriptor }));
  });

  return { snapshot, path, keepAliveFor, injectOnce };
});

const pathOf = (userId: string, attempt: number) =>
  pathed.has(userId)
    ? queueObserver(userId, attempt).pipe(Effect.flatMap((observer) => observer.path))
    : Effect.succeed<DeliveryPath>(null);

const ScriptedAccountStatus = AccountStatus.toLayer(
  Effect.succeed({
    deleteAuthUser: () => Effect.die("this fixture deletes no account"),
    markOnboarded: Effect.fnUntraced(function* (input) {
      const { userId } = input;
      const recorded = (attempts[userId] ??= []);
      const ordinal = stepsTaken[userId] ?? 0;
      stepsTaken[userId] = ordinal + 1;
      const step = scripts.get(userId)?.[ordinal] ?? succeedAtOnce;
      const startedAt = yield* Clock.currentTimeMillis;
      const path = yield* pathOf(userId, ordinal);

      if (plain.has(userId)) {
        yield* Effect.sleep(step.holdFor);
      } else {
        const { snapshot, keepAliveFor, injectOnce } = yield* queueObserver(userId, ordinal);

        yield* snapshot("start");

        if (step.inject !== undefined) {
          yield* injectOnce(step.inject);
        }

        yield* Effect.sleep(step.holdFor);

        for (const after of step.observeAfter ?? []) {
          yield* keepAliveFor(Effect.sleep(after).pipe(Effect.andThen(snapshot(`${after} ms after the attempt`))));
        }
      }

      const endedAt = yield* Clock.currentTimeMillis;
      recorded.push({ startedAt, endedAt, outcome: step.outcome, path });

      if (step.outcome === "failed") {
        return yield* AccountUpdateFailed.make({});
      }

      return undefined;
    }),
  }),
);

const SilentReminderMail = ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void }));

const RedeliveryLive = composeOnboarding("retry", accountCaseTimings).pipe(
  Layer.provide(
    Layer.mergeAll(
      CookieActorLookup,
      ScriptedAccountStatus,
      SilentReminderMail,
      ReminderOffsets.layer,
      HostedCaseStore,
      AccountCaseAlertLive,
    ),
  ),
  Layer.provide(DomainCloudflare.layerDurableObjects()),
);

/** Local fixture Worker scripting AccountStatus failures, hangs, and aborts to test policy queue redelivery. */
export default class RedeliveryWorker extends Cloudflare.Worker<RedeliveryWorker>()(
  "OnboardingRedelivery",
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

        if (pathname === "/attempts") {
          return yield* HttpServerResponse.json(attempts);
        }

        if (pathname === "/snapshots") {
          return yield* HttpServerResponse.json(snapshots);
        }

        if (pathname === "/injections") {
          return yield* HttpServerResponse.json(injections);
        }

        return yield* api.fetch;
      }),
    };
  }).pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the fixture Worker is its own runtime entry point.
    Effect.provide(RedeliveryLive),
  ),
) {}
