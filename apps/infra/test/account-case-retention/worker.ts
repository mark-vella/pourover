import * as Array from "effect/Array";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Cookies from "effect/http/Cookies";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import { type AggregateKit, type HandleInput, Platform, type StoredResult } from "@alchemy.run/domain/Platform";

import { ActorLookup } from "@pourover/backend/auth/ActorLookup";
import { compatibility } from "@pourover/backend/compatibility";
import { OnboardingWorker } from "@pourover/backend/onboarding/binding";
import { CaseReapply, CaseStoreFromLedger } from "@pourover/backend/onboarding/CaseStore";
import { CaseTimings } from "@pourover/backend/onboarding/CaseTimings";
import { composeOnboarding } from "@pourover/backend/onboarding/composeOnboarding";
import { CaseErasureLedger } from "@pourover/backend/onboarding/ledger/CaseErasureLedger";
import { AuthUserDirectory } from "@pourover/backend/onboarding/maintenance/AuthUserDirectory";
import {
  clientMaintenanceReceiver,
  isMaintenancePath,
} from "@pourover/backend/onboarding/maintenance/clientMaintenanceReceiver";
import {
  MaintenanceAdmission,
  readClientMaintenanceCapability,
} from "@pourover/backend/onboarding/maintenance/MaintenanceAdmission";
import { AccountNotWritable, AccountStatus } from "@pourover/onboarding/AccountStatus.external";
import type { AccountCaseTimings } from "@pourover/onboarding/Client/AccountCase";
import { AccountCaseAlert } from "@pourover/onboarding/Client/AccountCaseAlert.external";
import { ReminderMail } from "@pourover/onboarding/Client/ReminderMail.external";
import { ReminderOffsets } from "@pourover/onboarding/Client/ReminderOffsets";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";

import { Alerted, DrillLog, DrillRecorder, Erased, Scanned, Stored } from "./DrillLog.ts";

export const DRILL_CAPABILITY = "U8_CAPABILITY";

export const drillProfile = { displayName: "Sam", countryCode: "MT" } as const;

export const caseTimings: AccountCaseTimings = {
  review: Duration.seconds(20),
  finalNotice: Duration.seconds(40),
  expiry: Duration.seconds(60),
};

const firstReminderAfterExpiry = Layer.succeed(ReminderOffsets, {
  reminders: { "12h": Duration.seconds(120), "1w": Duration.hours(1), "1m": Duration.hours(2) },
  churnGrace: Duration.hours(1),
  expireAfterChurn: Option.none(),
});

const capabilityConfig = Config.option(Config.Redacted(DRILL_CAPABILITY));

/** The drill sends its capability as the `drill` cookie, a header Effect redacts (`effect/src/http/Headers.ts:503-511`). */
const holdsCapability = (capability: Option.Option<Redacted.Redacted>, cookie: string) =>
  Option.isSome(capability) &&
  Option.contains(Record.get(Cookies.parseHeader(cookie), "drill"), Redacted.value(capability.value));

/** `session=<userId>; drill=<capability>`: only a caller holding the stack's capability is a client. */
const DrillActorLookup = Layer.effect(
  ActorLookup,
  Effect.gen(function* () {
    const capability = yield* capabilityConfig;

    return {
      getActor: ({ cookie }: { readonly cookie: string }) =>
        Effect.succeed(
          holdsCapability(capability, cookie)
            ? Option.match(Record.get(Cookies.parseHeader(cookie), "session"), {
                onNone: () => null,
                onSome: (userId) => ({ userId, role: "client", status: "created" }) as const,
              })
            : null,
        ),
    };
  }),
);

const UnwritableAccountStatus = AccountStatus.toLayer(
  Effect.succeed({
    deleteAuthUser: () => Effect.die("this fixture deletes no account"),
    markOnboarded: () => Effect.fail(AccountNotWritable.make({ reason: "missing-user" })),
  }),
);

const SilentReminderMail = ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void }));

const RecordingAlert = AccountCaseAlert.toLayer(
  Effect.gen(function* () {
    const { record } = yield* DrillRecorder;

    return {
      raise: Effect.fnUntraced(function* ({ userId, stage }) {
        const at = yield* Clock.currentTimeMillis;

        yield* record(Alerted.make({ userId, stage, at }));
      }),
    };
  }),
);

const RecordingErasure = Layer.effect(
  DomainCloudflare.DomainErasure,
  Effect.gen(function* () {
    const erasure = yield* DomainCloudflare.DomainErasure;
    const { record } = yield* DrillRecorder;

    const recorded =
      (userId: string, call: string) =>
      (
        result:
          | DomainCloudflare.EraseHistoryResult
          | DomainCloudflare.PurgeInboxResult
          | DomainCloudflare.EraseViewResult
          | DomainCloudflare.SeedViewResult,
      ) =>
        Effect.flatMap(Clock.currentTimeMillis, (at) => record(Erased.make({ userId, call, result, at })));

    return DomainCloudflare.DomainErasure.of({
      ...erasure,
      eraseHistory: (target, request) =>
        Effect.tap(erasure.eraseHistory(target, request), recorded(target.id, "eraseHistory")),
      purgeInbox: (policy, source, through) =>
        Effect.tap(erasure.purgeInbox(policy, source, through), recorded(source.id, `purgeInbox ${policy.policyName}`)),
      eraseView: (view, source, request) =>
        Effect.tap(erasure.eraseView(view, source, request), recorded(source.id, `eraseView ${view.viewName}`)),
      seedView: (view, source) =>
        Effect.tap(erasure.seedView(view, source), recorded(source.id, `seedView ${view.viewName}`)),
    });
  }),
).pipe(Layer.provide(DomainCloudflare.layerErasure));

const seqOf = (key: string) => Number(String.slice(Option.getOrElse(String.lastIndexOf(":")(key), () => -1) + 1)(key));

// beta.88 stores an accepted result as `stored`, and still reads one stored before as `receipt`
// (`@alchemy.run/domain/src/Platform.ts:336-340`).
const receiptVersion = (sent: StoredResult) =>
  Predicate.isTagged(sent, "Accepted") ? ("stored" in sent ? sent.stored.version : sent.receipt.version) : -1;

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

const commandTag = (command: HandleInput["command"]) =>
  Predicate.hasProperty(command, "_tag") ? globalThis.String(command._tag) : "unknown";

const storedBefore = Effect.fnUntraced(function* ({ record }: DrillRecorder["Service"], input: HandleInput) {
  const found = yield* Effect.serviceOption(Cloudflare.DurableObjectState).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.die(new Error("The drill observed a command outside a Durable Object")),
        onSome: Effect.succeed,
      }),
    ),
  );

  const native = found.raw.storage;

  const [events, receipts] = yield* Effect.promise(() =>
    Promise.all([native.list({ prefix: "event:" }), native.list<StoredResult>({ prefix: "receipt:" })]),
  );

  const at = yield* Clock.currentTimeMillis;

  yield* record(
    Stored.make({
      userId: input.id,
      command: commandTag(input.command),
      version: input.version,
      events: Array.map(Array.fromIterable(events.keys()), seqOf),
      receipts: Array.map(Array.fromIterable(receipts), ([key, sent]) => ({
        id: String.slice("receipt:".length)(key),
        version: receiptVersion(sent),
      })),
      scheduled: scheduledIds(native),
      at,
    }),
  );
});

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

/** Each profile value as the JSON string token a stored copy of it serializes to. */
const profileTokens = Effect.forEach(Record.values(drillProfile), (text) => encodeJson(text), { concurrency: 1 });

const holdsProfile = Effect.fnUntraced(function* (tokens: ReadonlyArray<string>, value: Schema.Json) {
  const serialized = yield* encodeJson(value);

  return Array.some(tokens, (token) => String.includes(token)(serialized));
});

/** Lists the View object's stored keys whose values still hold a profile field, before it applies a delivery. */
const scannedView = Effect.fnUntraced(function* (
  { record }: DrillRecorder["Service"],
  key: string,
  deliveries: ReadonlyArray<{ readonly seq: number }>,
) {
  const found = yield* Effect.serviceOption(Cloudflare.DurableObjectState).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.die(new Error("The drill observed a View delivery outside a Durable Object")),
        onSome: Effect.succeed,
      }),
    ),
  );

  const stored = Array.fromIterable(found.raw.storage.kv.list<Schema.Json>());

  const tokens = yield* Effect.orDie(profileTokens);
  const holding = yield* Effect.orDie(Effect.filter(stored, ([, value]) => holdsProfile(tokens, value)));
  const holdingProfile = Array.map(holding, ([storedKey]) => storedKey);

  const at = yield* Clock.currentTimeMillis;

  yield* record(Scanned.make({ userId: key, seqs: Array.map(deliveries, ({ seq }) => seq), holdingProfile, at }));
});

const observedHandle =
  (recorder: DrillRecorder["Service"], className: string, kit: AggregateKit) => (input: HandleInput) =>
    Effect.gen(function* () {
      yield* recorder.place({ className, key: input.id });
      yield* storedBefore(recorder, input);

      return yield* kit.handle(input);
    });

const ObservedPlatform = Layer.effect(
  Platform,
  Effect.gen(function* () {
    const platform = yield* Platform;
    const recorder = yield* DrillRecorder;
    const { place } = recorder;

    const scanned = (key: string, deliveries: ReadonlyArray<{ readonly seq: number }>) =>
      scannedView(recorder, key, deliveries).pipe(
        Effect.catchCause((cause) => Effect.logWarning("drill View scan not recorded", { cause })),
      );

    return Platform.of({
      ...platform,
      model: (model) =>
        Effect.map(platform.model(model), (host) => ({
          ...host,
          // A label per block: the model's one class, `Onboarding.Domain`, names each block's object `<label>/<key>`
          // (`@alchemy.run/domain/src/Cloudflare/Version.ts:3-12`).
          aggregate: (aggregate, kit) =>
            host.aggregate(aggregate, {
              ...kit,
              handle: observedHandle(recorder, `${model.modelName}.${aggregate.aggregateName}Aggregate`, kit),
            }),
          view: (view, kit) =>
            host.view(view, {
              ...kit,
              observe: (key, deliveries) => (effect) =>
                kit.observe(
                  key,
                  deliveries,
                )(
                  place({ className: `${model.modelName}.${view.viewName}View`, key }).pipe(
                    Effect.andThen(scanned(key, deliveries)),
                    Effect.andThen(effect),
                  ),
                ),
            }),
          policy: (policy, kit) =>
            host.policy(policy, {
              ...kit,
              run: (delivery) =>
                place({ className: `${model.modelName}.${policy.policyName}Policy`, key: delivery.key }).pipe(
                  Effect.andThen(kit.run(delivery)),
                ),
            }),
        })),
    });
  }),
);

const LEDGER = "CaseErasureLedger";

const withPlacedCall = (
  exported: Cloudflare.DurableObjectExport,
  place: DrillRecorder["Service"]["place"],
): Cloudflare.DurableObjectExport => ({
  ...exported,
  // oxlint-disable effecttsgo/any-unknown-in-error-context -- alchemy types an export's constructor requirements as `any` (`alchemy/src/Workers/DurableObject.ts:43`), and the wrapper keeps them as they are.
  constructor: Effect.map(exported.constructor, (instance) =>
    Effect.map(instance, (ledger) => {
      const call = Predicate.hasProperty(ledger, "call") ? ledger.call : undefined;

      return Predicate.isFunction(call)
        ? {
            ...ledger,
            call: Effect.fnUntraced(function* (...request: ReadonlyArray<unknown>) {
              const native = yield* Effect.serviceOption(Cloudflare.DurableObjectState);
              const key = Option.match(native, { onNone: () => "none", onSome: ({ id }) => id.name ?? "unnamed" });

              yield* place({ className: LEDGER, key });

              // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- the export types its instance as a record of unknown methods (DurableObjectShape), so the wrapped call is untyped.
              return yield* Effect.suspend(() => call(...request));
            }),
          }
        : ledger;
    }),
  ),
  // oxlint-enable effecttsgo/any-unknown-in-error-context
});

/** The ledger is a hand-written class, so its in-object id is read by wrapping the Worker export of its `call`. */
const PlacedLedgerWorker = Layer.effect(
  Cloudflare.Worker.Self,
  Effect.gen(function* () {
    const worker = yield* Cloudflare.Worker;
    const { place } = yield* DrillRecorder;

    const placedExport: typeof worker.export = (name, value) =>
      worker.export(
        name,
        name === LEDGER && Cloudflare.isDurableObjectExport(value) ? withPlacedCall(value, place) : value,
      );

    return new Proxy(worker, {
      get: (target, property, receiver) =>
        // oxlint-disable-next-line anti-slop/no-reflect-get -- a Proxy forwards every other Worker field to the real Worker unchanged.
        property === "export" ? placedExport : Reflect.get(target, property, receiver),
    });
  }),
);

const PlacedLedger = CaseErasureLedger.layer.pipe(Layer.provide(PlacedLedgerWorker));

const caseStorage = Layer.mergeAll(RecordingErasure, PlacedLedger);

const DrillOnboardingLive = Layer.unwrap(
  Effect.gen(function* () {
    const capability = yield* readClientMaintenanceCapability;

    const adapters = Layer.mergeAll(
      DrillActorLookup,
      UnwritableAccountStatus,
      SilentReminderMail,
      firstReminderAfterExpiry,
      CaseStoreFromLedger.pipe(Layer.provide(caseStorage)),
      RecordingAlert,
    );

    return Layer.mergeAll(
      CaseReapply.layer.pipe(
        Layer.provide(caseStorage),
        Layer.provideMerge(composeOnboarding("record", caseTimings)),
        Layer.provide(adapters),
      ),
      MaintenanceAdmission.layer(capability, "record"),
      Layer.succeed(
        AuthUserDirectory,
        AuthUserDirectory.of({ describe: () => Effect.die("this fixture describes no auth user") }),
      ),
    );
  }),
).pipe(
  Layer.provideMerge(Layer.succeed(CaseTimings, caseTimings)),
  Layer.provide(ObservedPlatform),
  Layer.provide(DomainCloudflare.layerDurableObjects({ jurisdiction: "eu" })),
  Layer.provideMerge(DrillRecorder.layer),
);

export default OnboardingWorker.make(
  { main: import.meta.url, compatibility },
  Effect.gen(function* () {
    const api = yield* ClientOnboardingApi;
    const receiver = yield* clientMaintenanceReceiver;
    const logs = yield* DrillLog;
    const capability = yield* capabilityConfig;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;

        if (isMaintenancePath(request.url)) {
          return yield* receiver.fetch;
        }

        if (new URL(request.url, "http://localhost").pathname !== "/drill/log") {
          return yield* api.fetch;
        }

        if (!holdsCapability(capability, request.headers.cookie ?? "")) {
          return HttpServerResponse.empty({ status: 403 });
        }

        const entries = yield* logs.jurisdiction("eu").getByName("drill").list();

        return yield* HttpServerResponse.json(entries);
      }),
    };
  }).pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the fixture Worker is its own runtime entry point.
    Effect.provide(DrillOnboardingLive),
  ),
);
