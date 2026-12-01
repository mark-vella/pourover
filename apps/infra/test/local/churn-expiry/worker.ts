import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import { type AggregateKit, type HandleInput, Platform } from "@alchemy.run/domain/Platform";

import { CaseStoreLive } from "@pourover/backend/onboarding/CaseStore";
import { composeOnboarding } from "@pourover/backend/onboarding/composeOnboarding";
import { ReminderOffsetsFromConfig } from "@pourover/backend/onboarding/recording/ReminderOffsets";
import { CookieActorLookup } from "@pourover/backend/test/support/CookieActorLookup";
import { AccountStatus } from "@pourover/onboarding/AccountStatus.external";
import { accountCaseTimings } from "@pourover/onboarding/Client/AccountCase";
import { AccountCaseAlert } from "@pourover/onboarding/Client/AccountCaseAlert.external";
import { ReminderMail } from "@pourover/onboarding/Client/ReminderMail.external";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";

type Erasure = {
  readonly call: string;
  readonly result: DomainCloudflare.EraseHistoryResult | DomainCloudflare.PurgeInboxResult;
};

type Stored = {
  readonly command: string;
  readonly entries: ReadonlyArray<readonly [string, string]>;
  readonly scheduled: ReadonlyArray<string>;
};

// workerd runs the Worker and its Durable Objects in one isolate locally (see redelivery/worker.ts), so these record
// every call this process makes.
const erasures: Record<string, globalThis.Array<Erasure>> = {};

const stored: Record<string, globalThis.Array<Stored>> = {};

const recordErasure = (
  userId: string,
  call: string,
  result: DomainCloudflare.EraseHistoryResult | DomainCloudflare.PurgeInboxResult,
) => Effect.sync(() => (erasures[userId] ??= []).push({ call, result }));

const RecordingErasure = Layer.effect(
  DomainCloudflare.DomainErasure,
  Effect.gen(function* () {
    const erasure = yield* DomainCloudflare.DomainErasure;

    return DomainCloudflare.DomainErasure.of({
      ...erasure,
      eraseHistory: (target, request) =>
        Effect.tap(erasure.eraseHistory(target, request), (result) => recordErasure(target.id, "eraseHistory", result)),
      purgeInbox: (policy, source, through) =>
        Effect.tap(erasure.purgeInbox(policy, source, through), (result) =>
          recordErasure(source.id, `purgeInbox ${policy.policyName}`, result),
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

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const observedHandle = (kit: AggregateKit) => (input: HandleInput) =>
  Effect.gen(function* () {
    const native = yield* nativeStorage;
    const entries = yield* Effect.promise(() => native.list());

    const encoded = yield* Effect.forEach(
      Array.fromIterable(entries),
      ([key, value]) =>
        encodeJson(value).pipe(
          Effect.orDie,
          Effect.map((text) => [key, text] as const),
        ),
      { concurrency: 1 },
    );

    (stored[input.id] ??= []).push({
      command: commandTag(input.command),
      entries: encoded,
      scheduled: scheduledIds(native),
    });

    return yield* kit.handle(input);
  });

const ObservedPlatform = Layer.effect(
  Platform,
  Effect.gen(function* () {
    const platform = yield* Platform;

    return Platform.of({
      ...platform,
      model: (model) =>
        Effect.map(platform.model(model), (host) => ({
          ...host,
          aggregate: (aggregate, kit) => host.aggregate(aggregate, { ...kit, handle: observedHandle(kit) }),
        })),
    });
  }),
);

const WritesEveryAccount = AccountStatus.toLayer(
  Effect.succeed({
    deleteAuthUser: () => Effect.die("this fixture deletes no account"),
    markOnboarded: () => Effect.void,
  }),
);

const SilentReminderMail = ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void }));

const SilentAlert = AccountCaseAlert.toLayer(Effect.succeed({ raise: () => Effect.void }));

const ChurnExpiryLive = composeOnboarding("retry", accountCaseTimings).pipe(
  Layer.provide(
    Layer.mergeAll(
      CookieActorLookup,
      WritesEveryAccount,
      SilentReminderMail,
      ReminderOffsetsFromConfig,
      CaseStoreLive.pipe(Layer.provide(RecordingErasure)),
      SilentAlert,
    ),
  ),
  Layer.provide(ObservedPlatform),
  Layer.provide(DomainCloudflare.layerDurableObjects()),
);

export default class ChurnExpiryWorker extends Cloudflare.Worker<ChurnExpiryWorker>()(
  "OnboardingChurnExpiry",
  { main: import.meta.url },
  Effect.gen(function* () {
    const api = yield* ClientOnboardingApi;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const { pathname } = new URL(request.url, "http://localhost");
        const [, action, userId = ""] = String.split("/")(pathname);

        switch (action) {
          case "erasures":
            return yield* HttpServerResponse.json(erasures[userId] ?? []);

          case "stored":
            return yield* HttpServerResponse.json(stored[userId] ?? []);

          default:
            return yield* api.fetch;
        }
      }),
    };
  }).pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the fixture Worker is its own runtime entry point.
    Effect.provide(ChurnExpiryLive),
  ),
) {}
