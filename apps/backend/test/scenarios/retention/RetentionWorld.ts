import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import type * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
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

const Raised = Schema.Struct({ stage: Schema.String, step: Step, outcome: Schema.Literals(["raised", "failed"]) });

const Erasure = Schema.Struct({ step: Step, call: Schema.String, result: Schema.Unknown });

const Stored = Schema.Struct({
  command: Schema.String,
  version: Schema.Int,
  events: Schema.Array(Schema.Int),
  receipts: Schema.Array(Schema.Struct({ id: Schema.String, version: Schema.Int })),
  outbox: Schema.Array(Schema.Int),
  scheduled: Schema.Array(Schema.String),
  recorded: Schema.NullOr(Schema.Union([Schema.Literal("rejected"), Schema.Array(Schema.String)])),
});

const Run = Schema.Struct({
  policy: Schema.String,
  seq: Schema.Int,
  tag: Schema.String,
  startedAt: Step,
  held: Schema.Boolean,
  ranAt: Schema.NullOr(Step),
  acknowledged: Schema.Boolean,
  outcome: Schema.Literals(["running", "ok", "failed", "crashed"]),
});

const Write = Schema.Struct({
  endedAt: Schema.NullOr(Step),
  outcome: Schema.Literals(["not-writable", "onboarded", "held"]),
});

const Mail = Schema.Struct({ stage: Schema.String, deliveryKey: Schema.String });

const Armed = Schema.Struct({ commandId: Schema.String, step: Step });

/** What one world recorded of one user, as both drivers hand it to a scenario. Order is a step, never a time. */
export const UserRecords = Schema.Struct({
  alerts: Schema.Array(Raised),
  erasures: Schema.Array(Erasure),
  stored: Schema.Array(Stored),
  runs: Schema.Array(Run),
  writes: Schema.Array(Write),
  mail: Schema.Array(Mail),
  armedExpiries: Schema.Array(Armed),
});

export type UserRecords = typeof UserRecords.Type;

type Mutable<A> = { -readonly [K in keyof A]: A[K] };

type RunRecord = Mutable<typeof Run.Type>;

type StoredRecord = Mutable<typeof Stored.Type>;

type WriteRecord = Mutable<typeof Write.Type>;

/** What one world's adapters and observers recorded, by user id. Fast makes one per case, full one per isolate. */
export interface Records {
  step: number;
  readonly alerts: Record<string, globalThis.Array<typeof Raised.Type>>;
  readonly erasures: Record<string, globalThis.Array<typeof Erasure.Type>>;
  readonly stored: Record<string, globalThis.Array<StoredRecord>>;
  readonly runs: Record<string, globalThis.Array<RunRecord>>;
  readonly writes: Record<string, globalThis.Array<WriteRecord>>;
  readonly mail: Record<string, globalThis.Array<typeof Mail.Type>>;
  readonly armedExpiries: Record<string, globalThis.Array<typeof Armed.Type>>;
  readonly released: Set<string>;
  readonly eraseCrashed: Set<string>;
  readonly versionZeroOpenedAt: Map<string, DateTime.Utc>;
  readonly policyStores: Map<string, PolicyStore>;
}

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
  String.slice(Option.match(String.indexOf("/")(stream), { onNone: () => 0, onSome: (at) => at + 1 }))(stream);

/** Holds a fixture step until `ready`, reading it every 100 ms, and dies after 45 seconds of it. */
const holdUntil = (userId: string, hold: string, ready: () => boolean) =>
  Effect.sync(ready).pipe(
    Effect.repeat({ schedule: Schedule.spaced("100 millis"), until: (isReady) => isReady }),
    Effect.timeoutOrElse({
      duration: "45 seconds",
      orElse: () => Effect.die(new Error(`fixture: the ${hold} hold of ${userId} never released`)),
    }),
  );

const completed = (records: Records, userId: string) =>
  Array.some(
    records.stored[userId] ?? [],
    ({ command, recorded }) => command === "CompleteOnboarding" && Array.isArray(recorded) && recorded.length > 0,
  );

const hasCall = (records: Records, userId: string, call: string) =>
  Array.some(records.erasures[userId] ?? [], (erasure) => erasure.call === call);

/** Alerts that fail on every raise. */
const alertFailsEveryTime = new Map<string, ReadonlyArray<string>>([
  [users.stuck, ["review", "final-notice"]],
  [users.crashAfterErase, ["review", "final-notice"]],
]);

/** An alert whose first raise fails. */
const alertFailsOnce = new Map<string, string>([[users.flaky, "expired"]]);

/** An alert whose first raise lands, then its answer is lost. */
const alertCrashesOnceAfterRaise = new Map<string, string>([[users.crashAfterAlert, "expired"]]);

/** Both of the user's AccountWrite runs ended well and their inbox rows are gone. */
const writesAcknowledged = (records: Records, userId: string) => {
  const writing = Array.filter(records.runs[userId] ?? [], (run) => run.policy === "AccountWrite");

  return writing.length === 2 && Array.every(writing, (run) => run.outcome === "ok" && run.acknowledged);
};

/** A history erase held until the world reaches a point. */
const eraseWaitsFor = new Map<string, (records: Records, userId: string) => boolean>([
  [users.retryAtExpiry, (records, userId) => records.released.has(userId)],
  [users.heldWrite, writesAcknowledged],
]);

/** A history erase that dies once, after it erased. */
const eraseCrashesOnceAfter = new Set<string>([users.crashAfterErase]);

type ErasureRunFault = { readonly redeliveryWaitsFor?: (records: Records, userId: string) => boolean };

/** A CaseErasure run that dies after its handler finished, once, and what its redelivery waits for. */
const erasureRunCrashesOnceAfter = new Map<string, ErasureRunFault>([
  [users.crashAfterConfirm, {}],
  [users.restart, { redeliveryWaitsFor: (records, userId) => (records.armedExpiries[userId] ?? []).length >= 2 }],
  [users.resolved, { redeliveryWaitsFor: (records, userId) => records.released.has(userId) }],
]);

/**
 * A policy run held until the world reaches a point, so a scenario's order does not rest on real time. The resolved
 * case's AccountCaseRetention run arms the case's timers only once CompleteOnboarding has committed: the review then
 * fires after the case resolved, in both modes, where on workerd it used to race the retry. The late reminder's
 * delivery runs only once the erase purged its row.
 */
const policyRunWaitsFor = new Map<string, (records: Records, userId: string) => boolean>([
  [`AccountCaseRetention ${users.resolved}`, completed],
  [`ReminderDelivery ${users.lateMail}`, (records, userId) => hasCall(records, userId, "purgeInbox ReminderDelivery")],
  // The drift check's user whose Reminders inbox still holds rows when it reads the residue.
  [`Reminders ${users.driftHeld}`, (records, userId) => records.released.has(userId)],
]);

/** Policies whose acknowledgement a scenario reads, beyond CaseErasure's, which every scenario reads. */
const acknowledgementsWatched = new Map<string, ReadonlyArray<string>>([[users.heldWrite, ["AccountWrite"]]]);

type AccountWriteMode = "unwritable" | "writes-on-retry" | "held-until-erasure-on-retry";

/** How the second account write goes; the first is always refused as not writable. */
const accountWrites = new Map<string, AccountWriteMode>([
  [users.heldWrite, "held-until-erasure-on-retry"],
  [users.resolved, "writes-on-retry"],
]);

const recordingAlert = (records: Records) =>
  AccountCaseAlert.toLayer(
    Effect.succeed({
      raise: ({ userId, stage }) =>
        Effect.suspend(() => {
          const recorded = (records.alerts[userId] ??= []);
          const firstOfStage = !Array.some(recorded, (raised) => raised.stage === stage);

          const failing =
            (alertFailsEveryTime.get(userId) ?? []).includes(stage) ||
            (alertFailsOnce.get(userId) === stage && firstOfStage);

          const crashesAfter = alertCrashesOnceAfterRaise.get(userId) === stage && firstOfStage;

          recorded.push({ stage, step: nextStep(records), outcome: failing ? "failed" : "raised" });

          if (failing) {
            return Effect.die(`fixture: the ${stage} alert of ${userId} fails`);
          }

          return crashesAfter
            ? Effect.die(`fixture: the ${stage} alert of ${userId} was raised, then lost`)
            : Effect.void;
        }),
    }),
  );

const recordErasure = (
  records: Records,
  userId: string,
  call: string,
  result: DomainCloudflare.EraseHistoryResult | DomainCloudflare.PurgeInboxResult,
) => Effect.sync(() => (records.erasures[userId] ??= []).push({ step: nextStep(records), call, result }));

const recordingErasure = (records: Records) =>
  Layer.effect(
    DomainCloudflare.DomainErasure,
    Effect.gen(function* () {
      const erasure = yield* DomainCloudflare.DomainErasure;

      return DomainCloudflare.DomainErasure.of({
        ...erasure,
        eraseHistory: Effect.fnUntraced(function* (target, request) {
          const userId = target.id;
          const waitsFor = eraseWaitsFor.get(userId);

          if (waitsFor !== undefined) {
            yield* holdUntil(userId, "eraseHistory", () => waitsFor(records, userId));
          }

          const result = yield* erasure.eraseHistory(target, request);
          yield* recordErasure(records, userId, "eraseHistory", result);

          if (eraseCrashesOnceAfter.has(userId) && !records.eraseCrashed.has(userId)) {
            records.eraseCrashed.add(userId);

            return yield* Effect.die(`fixture: ${userId} crashed after its history was erased`);
          }

          return result;
        }),
        purgeInbox: (policy, source, through) =>
          Effect.tap(erasure.purgeInbox(policy, source, through), (result) =>
            recordErasure(records, source.id, `purgeInbox ${policy.policyName}`, result),
          ),
      });
    }),
  ).pipe(Layer.provide(DomainCloudflare.layerErasure));

const nativeStorage = Effect.flatMap(Effect.serviceOption(Cloudflare.DurableObjectState), (state) =>
  Option.match(state, {
    onNone: () => Effect.die(new Error("The fixture ran outside a Durable Object")),
    onSome: (found) => Effect.succeed(found.raw.storage),
  }),
);

const seqOf = (key: string) =>
  Number(String.slice(Option.match(String.lastIndexOf(":")(key), { onNone: () => 0, onSome: (at) => at + 1 }))(key));

const scheduledIds = (native: Cloudflare.DurableObjectState["Service"]["raw"]["storage"]) => {
  const tables = native.sql
    .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'alchemy_alarm_callbacks'")
    .toArray();

  return tables.length === 0
    ? []
    : Array.map(
        native.sql
          .exec<{ id: string }>("SELECT id FROM alchemy_alarm_callbacks WHERE callback = 'domain:schedule' ORDER BY id")
          .toArray(),
        ({ id }) => id,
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
      events: Array.map(Array.fromIterable(events.keys()), seqOf),
      receipts: Array.map(Array.fromIterable(receipts), ([key, sent]) => ({
        id: String.slice("receipt:".length)(key),
        version: receiptVersion(sent),
      })),
      outbox: Array.map(Array.fromIterable(outbox.values()), (delivery) => delivery.seq),
      scheduled: scheduledIds(native),
      recorded: null,
    };

    (records.stored[input.id] ??= []).push(entry);

    const result = yield* kit.handle(input);

    entry.recorded = Predicate.isTagged(result, "Rejected")
      ? "rejected"
      : Array.map(result.events, ({ event }) => tagOf(event));

    return result;
  });

const inboxHolds = (delivery: Delivery) =>
  Effect.flatMap(nativeStorage, (native) => Effect.promise(() => native.list<Delivery>({ prefix: "inbox:" }))).pipe(
    Effect.map((rows) =>
      Array.some(
        Array.fromIterable(rows.values()),
        (row) => row.source === delivery.source && row.seq === delivery.seq,
      ),
    ),
  );

/**
 * The queue deletes a row only after its run returns (queue in @alchemy.run/domain src/DurableObjects.ts), so the
 * object watches its own inbox for that delete in the background, as the deleted workerd fixtures did. Both modes run
 * it, so "acknowledged" means the same reading of the same storage in each.
 */
const recordAcknowledgement = Effect.fnUntraced(function* (run: RunRecord, delivery: Delivery) {
  const state = yield* Effect.serviceOption(Cloudflare.DurableObjectState);
  const runtime = yield* Effect.serviceOption(Alchemy.RuntimeContext);

  if (Option.isNone(state) || Option.isNone(runtime)) {
    return yield* Effect.die(new Error("The fixture ran outside a Durable Object event"));
  }

  const acknowledged = inboxHolds(delivery).pipe(
    Effect.repeat({ schedule: Schedule.spaced("50 millis"), until: (holds) => !holds }),
    Effect.timeout("10 seconds"),
    Effect.map(() => {
      run.acknowledged = true;
    }),
  );

  return yield* state.value.waitUntil(acknowledged).pipe(Effect.provideService(Alchemy.RuntimeContext, runtime.value));
});

const observedRun = (records: Records, policyName: string, kit: PolicyKit) => (delivery: Delivery) =>
  Effect.gen(function* () {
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

    const waitsFor = redelivered ? erasureFault?.redeliveryWaitsFor : policyRunWaitsFor.get(`${policyName} ${userId}`);

    if (waitsFor !== undefined) {
      run.held = true;
      yield* holdUntil(userId, `${policyName} run`, () => waitsFor(records, userId));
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
      return yield* Effect.die(`fixture: ${userId} crashed after the ${policyName} handler finished`);
    }

    // Only the acknowledgements a scenario reads are watched: a watcher left polling when a case ends is work in flight.
    const watched = policyName === "CaseErasure" || (acknowledgementsWatched.get(userId) ?? []).includes(policyName);

    return yield* watched ? recordAcknowledgement(run, delivery) : Effect.void;
  });

/** Records each arming of a case's expiry, so a scenario can order a redelivery after a newer case's arming. */
const armingStore =
  (records: Records) =>
  (store: AggregateStore): AggregateStore => ({
    ...store,
    // beta.86 names a scheduled job by the `commandId` its caller passes; `meta.commandId` is the arming's own id
    // (@alchemy.run/domain src/Model.ts:797-812).
    schedule: (id, name, command, meta, due) =>
      Effect.tap(store.schedule(id, name, command, meta, due), () =>
        Effect.sync(() => {
          if (String.startsWith("case-expire:")(name)) {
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
              Effect.map(
                host.aggregate(aggregate, { ...kit, handle: observedHandle(records, kit) }),
                armingStore(records),
              ),
            policy: (policy, kit) =>
              Effect.tap(host.policy(policy, { ...kit, run: observedRun(records, policy.policyName, kit) }), (store) =>
                Effect.sync(() => records.policyStores.set(policy.policyName, store)),
              ),
          })),
      });
    }),
  );

const faultAccountStatus = (records: Records) =>
  AccountStatus.toLayer(
    Effect.succeed({
      deleteAuthUser: () => Effect.die("this fixture deletes no account"),
      markOnboarded: Effect.fnUntraced(function* ({ userId }) {
        const recorded = (records.writes[userId] ??= []);
        const mode = recorded.length === 0 ? "unwritable" : (accountWrites.get(userId) ?? "unwritable");
        const write: WriteRecord = { endedAt: null, outcome: "held" };
        recorded.push(write);

        if (mode === "held-until-erasure-on-retry") {
          yield* holdUntil(userId, "markOnboarded", () =>
            Array.some(records.runs[userId] ?? [], (run) => run.policy === "CaseErasure"),
          );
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
      send: ({ userId, stage, deliveryKey }) =>
        Effect.sync(() => void (records.mail[userId] ??= []).push({ stage, deliveryKey })),
    }),
  );

/** The world's services over a Domain `Platform` its host supplies. */
export const world = (records: Records, name: WorldName) => {
  const caseStore = CaseStoreLive.pipe(Layer.provide(recordingErasure(records)));

  return Layer.mergeAll(
    composeOnboarding("record", caseTimings).pipe(
      Layer.provide(
        Layer.mergeAll(
          CookieActorLookup,
          faultAccountStatus(records),
          recordingReminderMail(records),
          reminderOffsetsOf[name],
          caseStore,
          recordingAlert(records),
        ),
      ),
    ),
    caseStore,
    DomainCloudflare.layerErasure,
  ).pipe(Layer.provide(observedPlatform(records)));
};

const maintenanceRequest = MaintenanceRequestId.make("4c1d2e3f-5a6b-4c7d-8e9f-0a1b2c3d4e5f");

/** The owner's maintenance retry of the first attempt, as the deleted workerd fixtures' `retry` route sent it. */
export const retry = Effect.fnUntraced(function* ({ userId }: { readonly userId: string }) {
  const onboardings = yield* ClientOnboarding;

  return yield* onboardings
    .send(
      ResolveAccountResolution.make({
        userId: UserId.make(userId),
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

export const Residue = Schema.Array(Schema.Struct({ policy: Schema.String, purged: Schema.Int }));

/** What every policy's inbox still holds of this client through `through`, purging it to read. */
export const residue = Effect.fnUntraced(function* ({
  userId,
  through,
}: {
  readonly userId: string;
  readonly through: number;
}) {
  const erasure = yield* DomainCloudflare.DomainErasure;

  return yield* Effect.forEach(
    Onboarding.definitions.policies,
    (policy) =>
      Effect.map(erasure.purgeInbox(policy, ClientOnboarding.ref(UserId.make(userId)), through), ({ purged }) => ({
        policy: policy.policyName,
        purged,
      })),
    { concurrency: 1 },
  );
});

const encodeExpired = Schema.encodeUnknownEffect(Schema.toCodecJson(AccountCaseExpired));

/**
 * Hands a `CaseErasure` delivery of an unresolved expiry at seq 8 straight to the policy's inbox, for an aggregate
 * that never wrote. A policy run addresses its source by the envelope's id, not the delivery's stream (policyKit in
 * @alchemy.run/domain src/Kernel.ts).
 */
export const deliverToVersionZero = Effect.fnUntraced(function* (
  records: Records,
  { userId }: { readonly userId: string },
) {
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

  const encoded = yield* encodeExpired(event).pipe(Effect.orDie);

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

/** Asks the case store directly to erase the version-zero delivery's case, as `CaseErasure` would. */
export const eraseVersionZero = Effect.fnUntraced(function* (
  records: Records,
  { userId }: { readonly userId: string },
) {
  const caseStore = yield* CaseStore;
  const openedAt = records.versionZeroOpenedAt.get(userId);

  if (openedAt === undefined) {
    return yield* Effect.die(new Error(`${userId} has no version-zero delivery to erase`));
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
