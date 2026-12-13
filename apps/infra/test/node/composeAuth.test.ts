import * as Alchemy from "alchemy";
import type { AlchemyContext } from "alchemy/AlchemyContext";
import * as Output from "alchemy/Output";
import { tryFindProviderRegistrationByType } from "alchemy/Provider";
import type { CompiledStack, StackEffect } from "alchemy/Stack";
import type { Stage } from "alchemy/Stage";
import { InMemoryService, State } from "alchemy/State";
import { isDurableObjectExport } from "alchemy/Workers/DurableObject";
import { makeDurableObjectBridge } from "alchemy/Workers/Workerd/DurableObjectBridge";
import * as Array from "effect/Array";
import type * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect, it } from "@effect/vitest";

import { AUTH_NETWORK_RATE_LIMIT, AUTH_RATE_LIMIT } from "@pourover/backend/api/AuthRateLimit";
import { SendingAuthWorker } from "@pourover/backend/auth/worker";
import { MaintenanceCredentialId } from "@pourover/backend/onboarding/maintenance/MaintenanceAdmission";
import { SendingOnboardingWorker } from "@pourover/backend/onboarding/worker";
import { fakeDurableObjectState, persistedObject } from "@pourover/backend/test/support/fakeDurableObjectState";
import { CurrentActor } from "@pourover/onboarding/CurrentActor.context";
import { UserId } from "@pourover/onboarding/UserId";

import Pourover, { composePourover } from "../../alchemy.run.ts";
import type { TestStackAuthRateLimit } from "../../src/AuthRateLimit.ts";
import { type ComposeAuthSettings, composeAuth } from "../../src/composeAuth.ts";
import { providers } from "../../src/providers.ts";
import { type DeployStage, type StageSettings, stageSettings } from "../../src/StageSettings.ts";
import { composeTestStack } from "../composeTestStack.ts";
import { evaluated } from "../support/evaluated.ts";

const inMemoryState = () => Layer.succeed(State, InMemoryService());

type EvaluatedStack<A> = StackEffect<CompiledStack<A>, Config.ConfigError, Stage | AlchemyContext>;

const compiled = <A>(stack: EvaluatedStack<A>, stage: string) =>
  evaluated(stack, stage, (declared) => Effect.succeed(declared.bindings));

const outputWithFakeUrls = <A>(declared: CompiledStack<A>) =>
  Output.evaluate(
    declared.output,
    Function.pipe(
      Record.values(declared.resources),
      Array.map((resource) => [resource.FQN, { url: `https://${resource.FQN}.example.test` }] as const),
      Record.fromEntries,
    ),
  );

const boundAs = (bindings: CompiledStack["bindings"], names: ReadonlyArray<string>) =>
  Array.flatMap(Record.toEntries(bindings), ([worker, declared]) =>
    Array.flatMap(declared, (binding) =>
      names.includes(binding.sid) ? [{ worker, sid: binding.sid, data: binding.data }] : [],
    ),
  );

const composedWith = (settings: ComposeAuthSettings) =>
  Alchemy.Stack(
    "PouroverStageSettings",
    { providers, state: inMemoryState() },
    composeAuth(SendingAuthWorker, SendingOnboardingWorker, undefined, settings),
  );

it.effect("binds ACCOUNT_RESOLUTION=record on the Onboarding Worker only when the stage records resolutions", () =>
  Effect.gen(function* () {
    const recording = yield* compiled(
      composedWith({ accountResolution: "record", clientMaintenance: Option.none() }),
      "prod",
    );

    const retrying = yield* compiled(
      composedWith({ accountResolution: "retry", clientMaintenance: Option.none() }),
      "prod",
    );

    expect(boundAs(recording, ["ACCOUNT_RESOLUTION"])).toEqual([
      {
        worker: "Onboarding",
        sid: "ACCOUNT_RESOLUTION",
        data: { bindings: [{ type: "plain_text", name: "ACCOUNT_RESOLUTION", text: "record" }] },
      },
    ]);

    expect(boundAs(retrying, ["ACCOUNT_RESOLUTION"])).toEqual([]);
  }),
);

const switches = ["ACCOUNT_RESOLUTION", "CLIENT_MAINTENANCE_KEY"];

it.effect.each(Record.keys(stageSettings) satisfies ReadonlyArray<DeployStage>)(
  "the %s stack binds the switches its stage settings turn on",
  (stage) =>
    Effect.gen(function* () {
      const bindings = yield* compiled(Pourover, stage);
      const { accountResolution, clientMaintenance } = stageSettings[stage];

      const resolutionSwitch = accountResolution === "record" ? ["ACCOUNT_RESOLUTION"] : [];
      const maintenanceSwitch = Option.isSome(clientMaintenance) ? ["CLIENT_MAINTENANCE_KEY"] : [];
      const expected = [...resolutionSwitch, ...maintenanceSwitch];

      const bound = Array.map(boundAs(bindings, switches), (binding) => `${binding.worker}:${binding.sid}`);

      expect(Array.sort(bound, Order.String)).toEqual(Array.map(expected, (sid) => `Onboarding:${sid}`));
    }),
);

const rateLimitOf = (bindings: CompiledStack["bindings"]) =>
  Array.map(boundAs(bindings, [AUTH_RATE_LIMIT, AUTH_NETWORK_RATE_LIMIT]), (binding) => ({
    worker: binding.worker,
    data: binding.data,
  }));

const decodeRateLimit = Schema.decodeUnknownEffect(
  Schema.Struct({ bindings: Schema.Tuple([Schema.Struct({ namespaceId: Schema.String })]) }),
);

type Simple = { readonly limit: number; readonly period: number };

const boundLimit = (name: string, simple: Simple) => ({
  worker: "Api",
  data: { bindings: [{ type: "ratelimit", name, namespaceId: expect.stringMatching(/^[1-9]\d*$/u), simple }] },
});

const limitedAt = (limits: { readonly client: Simple; readonly network: Simple }) => [
  boundLimit(AUTH_RATE_LIMIT, limits.client),
  boundLimit(AUTH_NETWORK_RATE_LIMIT, limits.network),
];

it.effect.each(Record.keys(stageSettings) satisfies ReadonlyArray<DeployStage>)(
  "the %s stack limits auth writes on the gateway to 10 a minute per client and 100 per IPv6 /48",
  (stage) =>
    Effect.gen(function* () {
      const bindings = yield* compiled(Pourover, stage);

      expect(rateLimitOf(bindings)).toEqual(
        limitedAt({ client: { limit: 10, period: 60 }, network: { limit: 100, period: 60 } }),
      );
    }),
);

it.effect("gives each stage and each of its two limits its own rate limit counters", () =>
  Effect.gen(function* () {
    const namespaceIds = yield* Effect.forEach(
      Record.keys(stageSettings),
      (stage) =>
        compiled(Pourover, stage).pipe(
          Effect.flatMap((bindings) =>
            Effect.forEach(rateLimitOf(bindings), (entry) => decodeRateLimit(entry.data), { concurrency: 1 }),
          ),
          Effect.map(Array.map((decoded) => decoded.bindings[0].namespaceId)),
        ),
      { concurrency: 1 },
    );

    const flat = Array.flatten(namespaceIds);

    expect({ bindings: flat.length, distinct: Array.dedupe(flat).length }).toEqual({
      bindings: 2 * Record.keys(stageSettings).length,
      distinct: 2 * Record.keys(stageSettings).length,
    });
  }),
);

const raisedLimits = {
  client: { limit: 600, period: 60 },
  network: { limit: 6000, period: 60 },
} satisfies TestStackAuthRateLimit;

it.effect("lets only a test stack's own settings raise the auth limits or turn them off", () =>
  Effect.gen(function* () {
    const settings = { accountResolution: "retry", clientMaintenance: Option.none() } satisfies StageSettings;

    const raised = yield* compiled(composedWith({ ...settings, testStackAuthRateLimit: raisedLimits }), "prod");

    const off = yield* compiled(composedWith({ ...settings, testStackAuthRateLimit: "off" }), "prod");

    expect({ raised: rateLimitOf(raised), off: rateLimitOf(off) }).toEqual({
      raised: limitedAt(raisedLimits),
      off: [],
    });
  }),
);

// The stack's own services hold its providers while it is read (`alchemy/src/EvalStack.ts:73-80`), and a deploy fails
// on a declared type none of them registers (`alchemy/src/Plan.ts:545-551`).
const providerCoverage = <A>(declared: CompiledStack<A>) => {
  const types = Function.pipe(
    Record.values(declared.resources),
    Array.map((resource) => resource.Type),
    Array.dedupe,
  );

  return Effect.filter(types, (type) => Effect.map(tryFindProviderRegistrationByType(type), Option.isNone)).pipe(
    Effect.map((unprovided) => ({ declaresBackfill: types.includes("Cloudflare.Domain.Backfill"), unprovided })),
  );
};

it.effect.each(Record.keys(stageSettings) satisfies ReadonlyArray<DeployStage>)(
  "the %s stack registers a provider for every resource it declares, the onboarding View's backfill included",
  (stage) =>
    Effect.gen(function* () {
      const providedFor = yield* evaluated(Pourover, stage, providerCoverage);

      expect(providedFor).toEqual({ declaresBackfill: true, unprovided: [] });
    }),
);

const withMaintenance = {
  accountResolution: "retry",
  clientMaintenance: Option.some({
    credentialId: MaintenanceCredentialId.make("owner-2026-11"),
    expiresAt: DateTime.makeUnsafe("2027-02-01T00:00:00Z"),
  }),
} satisfies StageSettings;

it.effect("the stack outputs the maintenance and backoffice URLs as values the deploy resolves", () =>
  Effect.gen(function* () {
    const on = yield* evaluated(
      Alchemy.Stack("PouroverOutputs", { providers, state: inMemoryState() }, composePourover(withMaintenance)),
      "prod",
      outputWithFakeUrls,
      {
        BACKOFFICE_OWNER_EMAIL: "owner@example.test",
        BACKOFFICE_ACCESS_ISSUER: "https://pourover-test.cloudflareaccess.com",
      },
    );

    const off = yield* evaluated(Pourover, "prod", outputWithFakeUrls);

    expect({ backofficeUrl: on.backofficeUrl, maintenanceUrl: on.maintenanceUrl }).toStrictEqual({
      backofficeUrl: "https://WwwBackoffice.example.test",
      maintenanceUrl: "https://ClientMaintenance.example.test",
    });

    expect({ backofficeUrl: off.backofficeUrl, maintenanceUrl: off.maintenanceUrl }).toStrictEqual({
      backofficeUrl: null,
      maintenanceUrl: null,
    });
  }),
);

const runtimeStub: Alchemy.BaseRuntimeContext = {
  Type: "Cloudflare.Worker",
  id: "Onboarding.Domain",
  env: {},
  get: () => Effect.undefined,
  set: (id) => Effect.succeed(id),
};

const hasRuntimeExports = (
  resource: CompiledStack["resources"][string],
): resource is CompiledStack["resources"][string] & {
  readonly exports: Effect.Effect<globalThis.Record<string, unknown>>;
} => Predicate.hasProperty(resource, "exports") && Effect.isEffect(resource.exports);

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Json));

const domainExportOf = <A>(stack: EvaluatedStack<A>) =>
  evaluated(
    stack,
    "dev",
    Effect.fnUntraced(function* (declared) {
      const onboarding = declared.resources.Onboarding;

      if (onboarding === undefined || !hasRuntimeExports(onboarding)) {
        return yield* Effect.die(new Error("Onboarding Worker resource exported no runtime exports"));
      }

      const exportsRecord = yield* onboarding.exports;

      return exportsRecord["Onboarding.Domain"];
    }),
  ).pipe(
    Effect.filterOrElse(isDurableObjectExport, () =>
      Effect.die(new Error("Onboarding.Domain export is not a DurableObjectExport")),
    ),
  );

type NativeFakeState = ReturnType<typeof fakeDurableObjectState>["native"];

const retainCheckFor = Effect.fnUntraced(function* <A>(stack: EvaluatedStack<A>) {
  const domainClass = yield* domainExportOf(stack);
  const context = yield* Effect.context<Scope.Scope>();
  const userId = UserId.make("u-retention-pin");
  const thirtyTwoDays = Duration.toMillis(Duration.days(32));

  class FakeBase {
    readonly ctx: NativeFakeState;
    readonly env: globalThis.Record<string, unknown>;
    constructor(state: NativeFakeState, env: globalThis.Record<string, unknown>) {
      this.ctx = state;
      this.env = env;
    }
  }

  const rpcSurface = { ["shape"]: () => ({}) };

  const Bridge = makeDurableObjectBridge(FakeBase, {
    getExport: () => ({
      build: (pin) => {
        const built = Promise.resolve({
          context,
          runtimeContext: {
            ...runtimeStub,
            exports: Effect.succeed({}),
            ...rpcSurface,
          },
          export: domainClass,
          ...rpcSurface,
          telemetry: () => Layer.empty,
        });

        pin(built);

        return built;
      },
    }),
    services: (state) =>
      Context.make(Cloudflare.Workers.DurableObjectState, Cloudflare.Workers.fromDurableObjectState(state)),
  });

  const DomainObject = Bridge("Onboarding.Domain");

  const makeInstance = Effect.fnUntraced(function* (objectName: string) {
    const storage = persistedObject();
    const pending: globalThis.Array<Promise<unknown>> = [];

    yield* Effect.addFinalizer(() =>
      Effect.forEach(pending, (promise) => Effect.exit(Effect.promise(() => promise)), {
        concurrency: 1,
        discard: true,
      }).pipe(Effect.ensuring(Effect.sync(() => storage.db.close()))),
    );

    const fake = fakeDurableObjectState(
      `Onboarding.Domain/${objectName}`,
      {
        gateDied: () => undefined,
        storageFailed: () => undefined,
        later: (task) => {
          queueMicrotask(task);
        },
        waitUntil: (promise) => {
          pending.push(promise);
        },
        alarmSet: () => undefined,
      },
      () => undefined,
      storage,
      objectName,
    );

    return { fake, instance: new DomainObject(fake.native, {}) };
  });

  const aggregate = yield* makeInstance(`Onboarding.ClientOnboardingAggregate/${userId}`);

  const oldReceipt = yield* decodeJson('{"_tag":"Accepted","stored":{"version":1,"count":1,"reply":null}}');

  aggregate.fake.poke("registered", true);
  aggregate.fake.poke("aged-scan:receipts", "done");
  aggregate.fake.poke("receipt:u-retention-pin:old", oldReceipt);
  aggregate.fake.poke("aged:receipts:0000000000000000:receipt:u-retention-pin:old", true);

  yield* TestClock.setTime(thirtyTwoDays);

  const startCommand = yield* decodeJson(`{"_tag":"StartOnboarding","userId":"${userId}"}`);

  yield* Effect.promise(() =>
    aggregate.instance.send(userId, startCommand, {
      commandId: `${userId}:new`,
      context: { [CurrentActor.key]: { userId, role: "client", status: "created" } },
    }),
  );

  const policy = yield* makeInstance(`Onboarding.RemindersPolicy/ClientOnboarding/${userId}`);
  policy.fake.poke("registered", true);
  policy.fake.poke("aged-scan:deliveries", "done");
  policy.fake.poke(`seen:ClientOnboarding/${userId}:1`, true);
  policy.fake.poke(`aged:deliveries:0000000000000000:seen:ClientOnboarding/${userId}:1`, true);

  const delivery = yield* decodeJson(
    `{"target":{"kind":"policy","name":"Reminders"},"key":"ClientOnboarding/${userId}","source":"ClientOnboarding/${userId}","seq":2,"origin":"ClientOnboarding","tag":"OnboardingStarted","event":{"_tag":"OnboardingStarted","at":"2026-12-08T00:00:00.000Z"},"envelope":{"id":"${userId}","stream":"ClientOnboarding/${userId}","seq":2,"at":${thirtyTwoDays},"commandId":"${userId}:new"}}`,
  );

  yield* Effect.promise(() => policy.instance.receive(delivery));

  return {
    keptReceiptPast30Days: aggregate.fake.peek.read("receipt:u-retention-pin:old") !== undefined,
    keptDeliveryMarkPast7Days: policy.fake.peek.read(`seen:ClientOnboarding/${userId}:1`) === true,
  };
});

it.effect(
  "both deployable Onboarding entries keep command receipts past 30 days and policy delivery marks past 7",
  () =>
    Effect.gen(function* () {
      const sendingStack = composedWith({ accountResolution: "retry", clientMaintenance: Option.none() });

      const recordingStack = Alchemy.Stack(
        "PouroverRecordingRetention",
        { providers, state: inMemoryState() },
        composeTestStack(),
      );

      const sending = yield* retainCheckFor(sendingStack);
      const recording = yield* retainCheckFor(recordingStack);

      expect({ sending, recording }).toStrictEqual({
        sending: { keptReceiptPast30Days: true, keptDeliveryMarkPast7Days: true },
        recording: { keptReceiptPast30Days: true, keptDeliveryMarkPast7Days: true },
      });
    }).pipe(Effect.scoped),
);
