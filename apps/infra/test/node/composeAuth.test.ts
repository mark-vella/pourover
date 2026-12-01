import * as Alchemy from "alchemy";
import type { AlchemyContext } from "alchemy/AlchemyContext";
import * as Output from "alchemy/Output";
import { tryFindProviderRegistrationByType } from "alchemy/Provider";
import type { CompiledStack, StackEffect } from "alchemy/Stack";
import type { Stage } from "alchemy/Stage";
import { InMemoryService, State } from "alchemy/State";
import * as Array from "effect/Array";
import type * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";

import { expect, it } from "@effect/vitest";

import { AUTH_NETWORK_RATE_LIMIT, AUTH_RATE_LIMIT } from "@pourover/backend/api/AuthRateLimit";
import { SendingAuthWorker } from "@pourover/backend/auth/worker";
import { MaintenanceCredentialId } from "@pourover/backend/onboarding/maintenance/MaintenanceAdmission";
import { SendingOnboardingWorker } from "@pourover/backend/onboarding/worker";

import Pourover, { composePourover } from "../../alchemy.run.ts";
import type { TestStackAuthRateLimit } from "../../src/AuthRateLimit.ts";
import { type ComposeAuthSettings, composeAuth } from "../../src/composeAuth.ts";
import { providers } from "../../src/providers.ts";
import { type DeployStage, type StageSettings, stageSettings } from "../../src/StageSettings.ts";
import { evaluated } from "../support/evaluated.ts";

const inMemoryState = () => Layer.succeed(State, InMemoryService());

const compiled = <A>(stack: StackEffect<CompiledStack<A>, Config.ConfigError, Stage | AlchemyContext>, stage: string) =>
  evaluated(stack, stage, (declared) => Effect.succeed(declared.bindings));

const outputWithFakeUrls = <A>(declared: CompiledStack<A>) =>
  Output.evaluate(
    declared.output,
    Record.fromEntries(
      Array.map(Record.values(declared.resources), ({ FQN }) => [FQN, { url: `https://${FQN}.example.test` }]),
    ),
  );

const boundAs = (bindings: CompiledStack["bindings"], names: ReadonlyArray<string>) =>
  Array.flatMap(Record.toEntries(bindings), ([worker, declared]) =>
    Array.flatMap(declared, ({ sid, data }) => (names.includes(sid) ? [{ worker, sid, data }] : [])),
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

      const bound = Array.map(boundAs(bindings, switches), ({ worker, sid }) => `${worker}:${sid}`);

      expect(Array.sort(bound, Order.String)).toEqual(Array.map(expected, (sid) => `Onboarding:${sid}`));
    }),
);

const rateLimitOf = (bindings: CompiledStack["bindings"]) =>
  Array.map(boundAs(bindings, [AUTH_RATE_LIMIT, AUTH_NETWORK_RATE_LIMIT]), ({ worker, data }) => ({ worker, data }));

const decodeRateLimit = Schema.decodeUnknownEffect(
  Schema.Struct({ bindings: Schema.Tuple([Schema.Struct({ namespaceId: Schema.String })]) }),
);

type Simple = { readonly limit: number; readonly period: number };

const boundLimit = (name: string, simple: Simple) => ({
  worker: "Api",
  data: { bindings: [{ type: "ratelimit", name, namespaceId: expect.stringMatching(/^[1-9]\d*$/u), simple }] },
});

const limitedAt = ({ client, network }: { readonly client: Simple; readonly network: Simple }) => [
  boundLimit(AUTH_RATE_LIMIT, client),
  boundLimit(AUTH_NETWORK_RATE_LIMIT, network),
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
            Effect.forEach(rateLimitOf(bindings), ({ data }) => decodeRateLimit(data), { concurrency: 1 }),
          ),
          Effect.map(Array.map(({ bindings: [{ namespaceId }] }) => namespaceId)),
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
  const types = Array.dedupe(Array.map(Record.values(declared.resources), ({ Type }) => Type));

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
