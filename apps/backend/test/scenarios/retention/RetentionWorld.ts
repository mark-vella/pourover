import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import type * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import {
  type AggregateKit,
  type AggregateStore,
  type Delivery,
  type HandleInput,
  Platform,
  type PolicyKit,
  type PolicyStore,
  type StoredResult,
} from "@alchemy.run/domain/Platform";

import { AccountNotWritable, AccountStatus } from "@pourover/onboarding/AccountStatus.external";
import { AccountCaseSeq, type AccountCaseTimings, ErasedThrough } from "@pourover/onboarding/Client/AccountCase";
import { AccountCaseAlert } from "@pourover/onboarding/Client/AccountCaseAlert.external";
import { AccountResolutionAuthority } from "@pourover/onboarding/Client/AccountResolutionAuthority.context";
import { firstAttempt } from "@pourover/onboarding/Client/AccountWriteOutcome";
import { CaseStore } from "@pourover/onboarding/Client/CaseStore.external";
import { ClientOnboarding } from "@pourover/onboarding/Client/ClientOnboarding.aggregate";
import { AccountCaseExpired } from "@pourover/onboarding/Client/ExpireAccountCase.command";
import { MaintenanceRequestId, maintenanceCommandIdOf } from "@pourover/onboarding/Client/MaintenanceRequestId";
import { ReminderMail } from "@pourover/onboarding/Client/ReminderMail.external";
import { ReminderOffsets } from "@pourover/onboarding/Client/ReminderOffsets";
import { ResolveAccountResolution } from "@pourover/onboarding/Client/ResolveAccountResolution.command";
import { Onboarding } from "@pourover/onboarding/Onboarding.model";
import { UserId } from "@pourover/onboarding/UserId";

import { CaseStoreLive } from "../../../src/onboarding/CaseStore.ts";
import { composeOnboarding } from "../../../src/onboarding/composeOnboarding.ts";
import { CookieActorLookup } from "../../support/CookieActorLookup.ts";
import { receiptVersion } from "../../support/EmulatedRestore.ts";
import { inWorkerEvent } from "../../support/inWorkerEvent.ts";

/**
 * The retention scenarios' world, shared by both modes: the onboarding model under `record` with 4, 8 and 12-second
 * case timings, `CaseStoreLive` over a recording `DomainErasure`, an observed platform, and the faults the tables
 * below plant per user. The fast driver hosts it on the in-process host; the full driver's fixture Worker hosts it on
 * local workerd. Nothing here reads the in-process host, so the two modes run the same world code.
 */
const caseTimings: AccountCaseTimings = {
  review: Duration.seconds(4),
  finalNotice: Duration.seconds(8),
  expiry: Duration.seconds(12),
};

/** A 12-hour reminder after 2 seconds, so a reminder falls due while the case is open. */
const shortReminders = Layer.succeed(ReminderOffsets, {
  reminders: { "12h": Duration.seconds(2), "1w": Duration.days(7), "1m": Duration.days(30) },
  churnGrace: Duration.days(1),
  expireAfterChurn: Option.none(),
});

/** The two worlds: the retention cases' default reminder offsets, and the fault cases' 2-second reminder. */
export type WorldName = "retention" | "faults";

const reminderOffsetsOf: Record<WorldName, Layer.Layer<ReminderOffsets, Config.ConfigError>> = {
  retention: ReminderOffsets.layer,
  faults: shortReminders,
};

/** Each scenario's user. A fault is a row keyed by one of them in a table below, so both modes plant the same faults. */
export const users = {
  sam: "u-sc-sam",
  stuck: "u-sc-stuck",
  flaky: "u-sc-flaky",
  heldWrite: "u-sc-held-write",
  lateMail: "u-sc-late-mail",
  retryAtExpiry: "u-sc-retry",
  restart: "u-sc-restart",
  versionZero: "u-sc-v0",
  crashAfterErase: "u-sc-crash-erase",
  crashAfterAlert: "u-sc-crash-alert",
  crashAfterConfirm: "u-sc-crash-confirm",
  resolved: "u-sc-resolved",
  drift: "u-sc-drift",
  driftHeld: "u-sc-drift-held",
} as const;

const Step = Schema.Int;

/** Recorded alert raise attempt and its outcome. */
export type Raised = typeof Raised.Type;

const Raised = Schema.Struct({ stage: Schema.String, step: Step, outcome: Schema.Literals(["raised", "failed"]) });

/** Recorded Domain erasure or inbox purge call and its returned result. */
export type Erasure = typeof Erasure.Type;

const Erasure = Schema.Struct({ step: Step, call: Schema.String, result: Schema.Unknown });

/** Snapshot of an aggregate's storage observed when handling one command. */
export type Stored = typeof Stored.Type;

const Stored = Schema.Struct({
  command: Schema.String,
  version: Schema.Int,
  events: Schema.Array(Schema.Int),
  receipts: Schema.Array(Schema.Struct({ id: Schema.String, version: Schema.Int })),
  outbox: Schema.Array(Schema.Int),
  scheduled: Schema.Array(Schema.String),
  recorded: Schema.Union([Schema.Literal("rejected"), Schema.Array(Schema.String)]).pipe(Schema.NullOr),
});

/** Recorded policy execution with its hold, timing, acknowledgement, and final outcome. */
export type Run = typeof Run.Type;

const Run = Schema.Struct({
  policy: Schema.String,
  seq: Schema.Int,
  tag: Schema.String,
  startedAt: Step,
  held: Schema.Boolean,
  ranAt: Step.pipe(Schema.NullOr),
  acknowledged: Schema.Boolean,
  outcome: Schema.Literals(["running", "ok", "failed", "crashed"]),
});

type Write = typeof Write.Type;

const Write = Schema.Struct({
  endedAt: Step.pipe(Schema.NullOr),
  outcome: Schema.Literals(["not-writable", "onboarded", "held"]),
});

type Mail = typeof Mail.Type;

const Mail = Schema.Struct({ stage: Schema.String, deliveryKey: Schema.String });

type Armed = typeof Armed.Type;

const Armed = Schema.Struct({ commandId: Schema.String, step: Step });

/** Per-user world records serialized across fast and full scenario drivers, ordered by monotonic step. */
export type UserRecords = typeof UserRecords.Type;

/** Schema for one user's recorded alerts, erasures, storage observations, policy runs, writes, mail, and armed expiries. */
export const UserRecords = Schema.Struct({
  alerts: Schema.Array(Raised),
  erasures: Schema.Array(Erasure),
  stored: Schema.Array(Stored),
  runs: Schema.Array(Run),
  writes: Schema.Array(Write),
  mail: Schema.Array(Mail),
  armedExpiries: Schema.Array(Armed),
});

type Mutable<A> = { -readonly [K in keyof A]: A[K] };

type RunRecord = Mutable<Run>;

type StoredRecord = Mutable<Stored>;

type WriteRecord = Mutable<Write>;

/** Mutable per-world recording store keyed by user id; fast creates one per case and full creates one per isolate. */
export interface Records {
  step: number;
  readonly alerts: Record<string, globalThis.Array<Raised>>;
  readonly erasures: Record<string, globalThis.Array<Erasure>>;
  readonly stored: Record<string, globalThis.Array<StoredRecord>>;
  readonly runs: Record<string, globalThis.Array<RunRecord>>;
  readonly writes: Record<string, globalThis.Array<WriteRecord>>;
  readonly mail: Record<string, globalThis.Array<Mail>>;
  readonly armedExpiries: Record<string, globalThis.Array<Armed>>;
  readonly released: Set<string>;
  readonly eraseCrashed: Set<string>;
  readonly versionZeroOpenedAt: Map<string, DateTime.Utc>;
  readonly policyStores: Map<string, PolicyStore>;
}

/** Creates an empty mutable recording store for one scenario world. */
export const freshRecords = (): Records => ({
  step: 0,
  alerts: {},
  erasures: {},
  stored: {},
  runs: {},
  writes: {},
  mail: {},
  armedExpiries: {},
  released: new Set(),
  eraseCrashed: new Set(),
  versionZeroOpenedAt: new Map(),
  policyStores: new Map(),
});

/** Reads the current recorded entries for `userId` from `records`. */
export const recordsOf = (records: Records, userId: string): UserRecords => ({
  alerts: records.alerts[userId] ?? [],
  erasures: records.erasures[userId] ?? [],
  stored: records.stored[userId] ?? [],
  runs: records.runs[userId] ?? [],
  writes: records.writes[userId] ?? [],
  mail: records.mail[userId] ?? [],
  armedExpiries: records.armedExpiries[userId] ?? [],
});

const nextStep = (records: Records) => {
  records.step += 1;

  return records.step;
};

const userOf = (stream: string) =>
  Function.pipe(stream, String.indexOf("/"), Option.match({ onNone: () => 0, onSome: (at) => at + 1 }), (start) =>
    Function.pipe(stream, String.slice(start)),
  );

type WorldCondition = (records: Records, userId: string) => boolean;

const holdUntil = (input: { readonly userId: string; readonly hold: string; readonly ready: () => boolean }) =>
  Effect.sync(input.ready).pipe(
    Effect.repeat({ schedule: Schedule.spaced("100 millis"), until: Boolean }),
    Effect.timeoutOrElse({
      duration: "45 seconds",
      orElse: () => Effect.die(new Error(`Fixture hold never released for ${input.hold} on ${input.userId}`)),
    }),
  );

const completed = (records: Records, userId: string) =>
  Array.some(
    records.stored[userId] ?? [],
    (entry) => entry.command === "CompleteOnboarding" && Array.isArray(entry.recorded) && entry.recorded.length > 0,
  );

const hasCall = (records: Records, input: { readonly userId: string; readonly call: string }) =>
  Array.some(records.erasures[input.userId] ?? [], (erasure) => erasure.call === input.call);

const alertFailsEveryTime = new Map<string, ReadonlyArray<string>>([
  [users.stuck, ["review", "final-notice"]],
  [users.crashAfterErase, ["review", "final-notice"]],
]);

const alertFailsOnce = new Map<string, string>([[users.flaky, "expired"]]);

const alertCrashesOnceAfterRaise = new Map<string, string>([[users.crashAfterAlert, "expired"]]);

const writesAcknowledged = (records: Records, userId: string) => {
  const writing = Array.filter(records.runs[userId] ?? [], (run) => run.policy === "AccountWrite");

  return writing.length === 2 && Array.every(writing, (run) => run.outcome === "ok" && run.acknowledged);
};

const eraseWaitsFor = new Map<string, WorldCondition>([
  [users.retryAtExpiry, (records, userId) => records.released.has(userId)],
  [users.heldWrite, writesAcknowledged],
]);

const eraseCrashesOnceAfter = new Set<string>([users.crashAfterErase]);

type ErasureRunFault = { readonly redeliveryWaitsFor?: WorldCondition | undefined };

const erasureRunCrashesOnceAfter = new Map<string, ErasureRunFault>([
  [users.crashAfterConfirm, {}],
  [users.restart, { redeliveryWaitsFor: (records, userId) => (records.armedExpiries[userId] ?? []).length >= 2 }],
  [users.resolved, { redeliveryWaitsFor: (records, userId) => records.released.has(userId) }],
]);

// Holds that replace wall-clock races across both fast and full modes: the resolved case's AccountCaseRetention run
// arms timers only after CompleteOnboarding commits, and the late reminder runs only after the erase purges its row.
const policyRunWaitsFor = new Map<string, WorldCondition>([
  [`AccountCaseRetention ${users.resolved}`, completed],
  [
    `ReminderDelivery ${users.lateMail}`,
    (records, userId) => hasCall(records, { userId, call: "purgeInbox ReminderDelivery" }),
  ],
  [`Reminders ${users.driftHeld}`, (records, userId) => records.released.has(userId)],
]);

const acknowledgementsWatched = new Map<string, ReadonlyArray<string>>([[users.heldWrite, ["AccountWrite"]]]);

type AccountWriteMode = "unwritable" | "writes-on-retry" | "held-until-erasure-on-retry";

const accountWrites = new Map<string, AccountWriteMode>([
  [users.heldWrite, "held-until-erasure-on-retry"],
  [users.resolved, "writes-on-retry"],
]);

const recordingAlert = (records: Records) =>
  AccountCaseAlert.toLayer(
    Effect.succeed({
      raise: (input) =>
        Effect.suspend(() => {
          const { userId, stage } = input;
          const recorded = (records.alerts[userId] ??= []);
          const firstOfStage = !Array.some(recorded, (raised) => raised.stage === stage);

          const failing =
            (alertFailsEveryTime.get(userId) ?? []).includes(stage) ||
            (alertFailsOnce.get(userId) === stage && firstOfStage);

          const crashesAfter = alertCrashesOnceAfterRaise.get(userId) === stage && firstOfStage;

          recorded.push({ stage, step: nextStep(records), outcome: failing ? "failed" : "raised" });

          if (failing) {
            return Effect.die(`Fixture alert failed for ${stage} on ${userId}`);
          }

          return crashesAfter ? Effect.die(`Fixture alert lost after raise for ${stage} on ${userId}`) : Effect.void;
        }),
    }),
  );

const recordErasure = (
  records: Records,
  input: {
    readonly userId: string;
    readonly call: string;
    readonly result: DomainCloudflare.EraseHistoryResult | DomainCloudflare.PurgeInboxResult;
  },
) =>
  Effect.sync(() =>
    (records.erasures[input.userId] ??= []).push({ step: nextStep(records), call: input.call, result: input.result }),
  );

const recordingErasure = (records: Records) =>
  Layer.effect(
    DomainCloudflare.DomainErasure,
    Effect.gen(function* () {
      const erasure = yield* DomainCloudflare.DomainErasure;

      return DomainCloudflare.DomainErasure.of({
        ...erasure,
        eraseHistory: Effect.fnUntraced(function* (target, request) {
          const { id } = target;
          const waitsFor = eraseWaitsFor.get(id);

          if (waitsFor !== undefined) {
            yield* holdUntil({ userId: id, hold: "eraseHistory", ready: () => waitsFor(records, id) });
          }

          const result = yield* erasure.eraseHistory(target, request);
          yield* recordErasure(records, { userId: id, call: "eraseHistory", result });

          if (eraseCrashesOnceAfter.has(id) && !records.eraseCrashed.has(id)) {
            records.eraseCrashed.add(id);

            return yield* Effect.die(`Fixture crashed after history erase for ${id}`);
          }

          return result;
        }),
        purgeInbox: (policy, source, through) =>
          Effect.tap(erasure.purgeInbox(policy, source, through), (result) =>
            recordErasure(records, { userId: source.id, call: `purgeInbox ${policy.policyName}`, result }),
          ),
      });
    }),
  ).pipe(Layer.provide(DomainCloudflare.layerErasure));

const nativeStorage = Effect.serviceOption(Cloudflare.DurableObjectState).pipe(
  Effect.flatMap(Effect.fromOption),
  Effect.mapBoth({
    onFailure: () => new Error("The fixture ran outside a Durable Object"),
    onSuccess: (found) => found.raw.storage,
  }),
  Effect.orDie,
);

type NativeStorage = Effect.Success<typeof nativeStorage>;

const seqOf = (key: string) =>
  Function.pipe(
    key,
    String.lastIndexOf(":"),
    Option.match({ onNone: () => 0, onSome: (at) => at + 1 }),
    (start) => Function.pipe(key, String.slice(start)),
    Number,
  );

const scheduledIds = (native: NativeStorage) => {
  const tables = native.sql
    .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'alchemy_alarm_callbacks'")
    .toArray();

  return tables.length === 0
    ? []
    : Array.map(
        native.sql
          .exec<{ id: string }>("SELECT id FROM alchemy_alarm_callbacks WHERE callback = 'domain:schedule' ORDER BY id")
          .toArray(),
        (row) => row.id,
      );
};

const tagOf = (json: HandleInput["command"]) =>
  Predicate.isObject(json) && Predicate.isString(json._tag) ? json._tag : "unknown";

const observedHandle = (records: Records, kit: AggregateKit) => (input: HandleInput) =>
  Effect.gen(function* () {
    const native = yield* nativeStorage;

    const [events, receipts, outbox] = yield* Effect.promise(() =>
      Promise.all([
        native.list({ prefix: "event:" }),
        native.list<StoredResult>({ prefix: "receipt:" }),
        native.list<Delivery>({ prefix: "outbox:" }),
      ]),
    );

    const entry: StoredRecord = {
      command: tagOf(input.command),
      version: input.version,
      events: Function.pipe(events.keys(), Array.fromIterable, Array.map(seqOf)),
      receipts: Function.pipe(
        receipts,
        Array.fromIterable,
        Array.map(([key, sent]) => ({
          id: Function.pipe(key, String.slice("receipt:".length)),
          version: receiptVersion(sent),
        })),
      ),
      outbox: Function.pipe(
        outbox.values(),
        Array.fromIterable,
        Array.map((delivery) => delivery.seq),
      ),
      scheduled: scheduledIds(native),
      recorded: null,
    };

    (records.stored[input.id] ??= []).push(entry);

    const result = yield* kit.handle(input);

    entry.recorded = Predicate.isTagged(result, "Rejected")
      ? "rejected"
      : Array.map(result.events, (recorded) => tagOf(recorded.event));

    return result;
  });

const inboxHolds = Effect.fnUntraced(function* (delivery: Delivery) {
  const native = yield* nativeStorage;
  const rows = yield* Effect.promise(() => native.list<Delivery>({ prefix: "inbox:" }));

  return Function.pipe(
    rows.values(),
    Array.fromIterable,
    Array.some((row) => row.source === delivery.source && row.seq === delivery.seq),
  );
});

/**
 * Watches the object's inbox via `waitUntil` until the queue deletes `delivery`'s row after the handler returns.
 *
 * **Details**
 *
 * The queue deletes a row only after its run returns (`queue` in `@alchemy.run/domain src/DurableObjects.ts`), so both
 * fast and full modes observe acknowledgement through the same storage read.
 */
const recordAcknowledgement = Effect.fnUntraced(function* (run: RunRecord, delivery: Delivery) {
  const maybeState = yield* Effect.serviceOption(Cloudflare.DurableObjectState);
  const maybeRuntime = yield* Effect.serviceOption(Alchemy.RuntimeContext);

  if (Option.isNone(maybeState) || Option.isNone(maybeRuntime)) {
    return yield* Effect.die(new Error("The fixture ran outside a Durable Object event"));
  }

  const acknowledged = inboxHolds(delivery).pipe(
    Effect.repeat({ schedule: Schedule.spaced("50 millis"), until: (holds) => !holds }),
    Effect.timeout("10 seconds"),
    Effect.map(() => {
      run.acknowledged = true;
    }),
  );

  return yield* maybeState.value
    .waitUntil(acknowledged)
    .pipe(Effect.provideService(Alchemy.RuntimeContext, maybeRuntime.value));
});

const observedRun =
  (records: Records, input: { readonly policyName: string; readonly kit: PolicyKit }) => (delivery: Delivery) =>
    Effect.gen(function* () {
      const { policyName, kit } = input;
      const userId = userOf(delivery.source);
      const recorded = (records.runs[userId] ??= []);
      const earlier = Array.filter(recorded, (run) => run.policy === policyName);
      const redelivered = Array.some(earlier, (run) => run.seq === delivery.seq);

      const run: RunRecord = {
        policy: policyName,
        seq: delivery.seq,
        tag: delivery.tag,
        startedAt: nextStep(records),
        held: false,
        ranAt: null,
        acknowledged: false,
        outcome: "running",
      };

      recorded.push(run);

      const erasureFault = policyName === "CaseErasure" ? erasureRunCrashesOnceAfter.get(userId) : undefined;

      const waitsFor = redelivered
        ? erasureFault?.redeliveryWaitsFor
        : policyRunWaitsFor.get(`${policyName} ${userId}`);

      if (waitsFor !== undefined) {
        run.held = true;
        yield* holdUntil({ userId, hold: `${policyName} run`, ready: () => waitsFor(records, userId) });
      }

      run.ranAt = nextStep(records);
      const exit = yield* Effect.exit(kit.run(delivery));

      if (Exit.isFailure(exit)) {
        run.outcome = "failed";

        return yield* Effect.failCause(exit.cause);
      }

      const crashes = erasureFault !== undefined && earlier.length === 0;

      run.outcome = crashes ? "crashed" : "ok";

      if (crashes) {
        return yield* Effect.die(`Fixture crashed after policy handler finished for ${policyName} on ${userId}`);
      }

      // Only the acknowledgements a scenario reads are watched: a watcher left polling when a case ends is work in flight.
      const watched = policyName === "CaseErasure" || (acknowledgementsWatched.get(userId) ?? []).includes(policyName);

      return yield* watched ? recordAcknowledgement(run, delivery) : Effect.void;
    });

/** Wraps an aggregate store to record each armed `case-expire:` schedule in `records`. */
const armingStore =
  (records: Records) =>
  (store: AggregateStore): AggregateStore => ({
    ...store,
    // beta.86 names a scheduled job by the `commandId` its caller passes; `meta.commandId` is the arming's own id
    // (@alchemy.run/domain src/Model.ts:797-812).
    schedule: (id, name, command, meta, due) =>
      Effect.tap(store.schedule(id, name, command, meta, due), () =>
        Effect.sync(() => {
          if (Function.pipe(name, String.startsWith("case-expire:"))) {
            (records.armedExpiries[id] ??= []).push({ commandId: name, step: nextStep(records) });
          }
        }),
      ),
  });

const observedPlatform = (records: Records) =>
  Layer.effect(
    Platform,
    Effect.gen(function* () {
      const platform = yield* Platform;

      return Platform.of({
        ...platform,
        model: (model) =>
          Effect.map(platform.model(model), (host) => ({
            ...host,
            aggregate: (aggregate, kit): Effect.Effect<AggregateStore> =>
              host
                .aggregate(aggregate, { ...kit, handle: observedHandle(records, kit) })
                .pipe(Effect.map(armingStore(records))),
            policy: (policy, kit) =>
              host
                .policy(policy, { ...kit, run: observedRun(records, { policyName: policy.policyName, kit }) })
                .pipe(Effect.tap((store) => Effect.sync(() => records.policyStores.set(policy.policyName, store)))),
          })),
      });
    }),
  );

const faultAccountStatus = (records: Records) =>
  AccountStatus.toLayer(
    Effect.succeed({
      deleteAuthUser: () => Effect.die("this fixture deletes no account"),
      markOnboarded: Effect.fnUntraced(function* (input) {
        const { userId } = input;
        const recorded = (records.writes[userId] ??= []);
        const mode = recorded.length === 0 ? "unwritable" : (accountWrites.get(userId) ?? "unwritable");
        const write: WriteRecord = { endedAt: null, outcome: "held" };
        recorded.push(write);

        if (mode === "held-until-erasure-on-retry") {
          yield* holdUntil({
            userId,
            hold: "markOnboarded",
            ready: () => Array.some(records.runs[userId] ?? [], (run) => run.policy === "CaseErasure"),
          });
        }

        write.endedAt = nextStep(records);
        write.outcome = mode === "unwritable" ? "not-writable" : "onboarded";

        return yield* mode === "unwritable" ? AccountNotWritable.make({ reason: "missing-user" }) : Effect.void;
      }),
    }),
  );

const recordingReminderMail = (records: Records) =>
  ReminderMail.toLayer(
    Effect.succeed({
      send: (input) =>
        Effect.sync(
          () => void (records.mail[input.userId] ??= []).push({ stage: input.stage, deliveryKey: input.deliveryKey }),
        ),
    }),
  );

/** Builds the shared retention world layer over whichever Domain `Platform` the host provides. */
export const world = (records: Records, name: WorldName) => {
  const caseStore = CaseStoreLive.pipe(Layer.provide(recordingErasure(records)));

  return Layer.mergeAll(
    composeOnboarding("record", caseTimings).pipe(
      Layer.provide([
        CookieActorLookup,
        faultAccountStatus(records),
        recordingReminderMail(records),
        reminderOffsetsOf[name],
        caseStore,
        recordingAlert(records),
      ]),
    ),
    caseStore,
    DomainCloudflare.layerErasure,
  ).pipe(Layer.provide(observedPlatform(records)));
};

const maintenanceRequest = MaintenanceRequestId.make("4c1d2e3f-5a6b-4c7d-8e9f-0a1b2c3d4e5f");

type UserIdInput = { readonly userId: string };

/** Sends a maintenance retry for the first attempt of `userId`'s account write and returns `"accepted"` or the rejection tag. */
export const retry = Effect.fnUntraced(function* (input: UserIdInput) {
  const onboardings = yield* ClientOnboarding;

  return yield* onboardings
    .send(
      ResolveAccountResolution.make({
        userId: UserId.make(input.userId),
        action: "retry",
        attempt: firstAttempt,
        requestId: maintenanceRequest,
      }),
      { commandId: maintenanceCommandIdOf(maintenanceRequest) },
    )
    .pipe(
      Effect.provideService(AccountResolutionAuthority, "record"),
      Effect.match({ onFailure: (rejection) => rejection._tag, onSuccess: () => "accepted" }),
    );
});

/** Schema for per-policy purged-row counts returned by {@link residue}. */
export const Residue = Schema.Array(Schema.Struct({ policy: Schema.String, purged: Schema.Int }));

/** Purges and returns remaining inbox row counts for every onboarding policy through `input.through`. */
export const residue = Effect.fnUntraced(function* (input: { readonly userId: string; readonly through: number }) {
  const erasure = yield* DomainCloudflare.DomainErasure;

  return yield* Effect.forEach(
    Onboarding.definitions.policies,
    (policy) =>
      erasure
        .purgeInbox(policy, ClientOnboarding.ref(UserId.make(input.userId)), input.through)
        .pipe(Effect.map((result) => ({ policy: policy.policyName, purged: result.purged }))),
    { concurrency: 1 },
  );
});

/**
 * Delivers an unresolved `AccountCaseExpired` event at seq 8 directly to `CaseErasure`'s inbox for an unwritten aggregate.
 *
 * **Details**
 *
 * A policy run addresses its source by the envelope's id, not the delivery's stream (`policyKit` in
 * `@alchemy.run/domain src/Kernel.ts`).
 */
export const deliverToVersionZero = Effect.fnUntraced(function* (records: Records, input: UserIdInput) {
  const { userId } = input;
  const store = records.policyStores.get("CaseErasure");

  if (store === undefined) {
    return yield* Effect.die(new Error("The CaseErasure policy is not hosted"));
  }

  const now = yield* DateTime.now;
  const { aggregate } = ClientOnboarding.ref(UserId.make(userId));
  const stream = `${aggregate}/${userId}`;
  records.versionZeroOpenedAt.set(userId, now);

  const event = AccountCaseExpired.make({
    at: now,
    openedSeq: AccountCaseSeq.make(5),
    openedAt: now,
    outcome: "unresolved",
  });

  const encoded = yield* Function.pipe(
    event,
    Schema.encodeEffect(Schema.toCodecJson(AccountCaseExpired)),
    Effect.orDie,
  );

  return yield* store.receive({
    target: { kind: "policy", name: "CaseErasure" },
    key: stream,
    source: stream,
    seq: 8,
    origin: aggregate,
    tag: "AccountCaseExpired",
    event: encoded,
    envelope: { id: userId, stream, seq: 8, at: DateTime.toEpochMillis(now), commandId: "case-expire:5" },
  } satisfies Delivery);
});

/** Asks `CaseStore` directly to erase the version-zero delivery's case for `input.userId`. */
export const eraseVersionZero = Effect.fnUntraced(function* (records: Records, input: UserIdInput) {
  const { userId } = input;
  const caseStore = yield* CaseStore;
  const openedAt = records.versionZeroOpenedAt.get(userId);

  if (openedAt === undefined) {
    return yield* Effect.die(new Error(`No version-zero delivery to erase for ${userId}`));
  }

  return yield* caseStore
    .erase({
      userId: UserId.make(userId),
      through: ErasedThrough.make(8),
      openedSeq: AccountCaseSeq.make(5),
      openedAt,
      mode: "unresolved",
    })
    .pipe(inWorkerEvent, Effect.orDie);
});
