import * as Alchemy from "alchemy";
import type { AlchemyContext } from "alchemy/AlchemyContext";
import * as Output from "alchemy/Output";
import type { CompiledStack, StackEffect } from "alchemy/Stack";
import type { Stage } from "alchemy/Stage";
import { InMemoryService, State } from "alchemy/State";
import * as Array from "effect/Array";
import type * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";

import { expect, it } from "@effect/vitest";

import { MaintenanceCredentialId } from "@pourover/backend/onboarding/maintenance/MaintenanceAdmission";

import Pourover, { composePourover } from "../../alchemy.run.ts";
import { providers } from "../../src/providers.ts";
import { evaluated } from "../support/evaluated.ts";

// What a deploy keys and orders by, written out from the stack as compiled before composeAuth's one-line-per-piece
// change: each resource's FQN and type (its state key, `alchemy/src/Resource.ts:463-466`), each bind's worker, sid and
// binding names, and each resource's upstreams, read from its props and bindings as the planner reads them
// (`alchemy/src/Plan.ts:477-485`). A refactor of the composition must leave all three as they are.

type AnyStack = StackEffect<CompiledStack<unknown>, Config.ConfigError, Stage | AlchemyContext>;

const withEverything = Alchemy.Stack(
  "Pourover",
  { providers, state: Layer.succeed(State, InMemoryService()) },
  composePourover({
    accountResolution: "retry",
    clientMaintenance: Option.some({
      credentialId: MaintenanceCredentialId.make("owner-2026-11"),
      expiresAt: DateTime.makeUnsafe("2027-02-01T00:00:00Z"),
    }),
  }),
);

const everySetting = {
  BACKOFFICE_OWNER_EMAIL: "owner@example.test",
  BACKOFFICE_ACCESS_ISSUER: "https://pourover-test.cloudflareaccess.com",
  MAIL_ZONE_ID: "0123456789abcdef0123456789abcdef",
};

const BindingData = Schema.Struct({
  bindings: Schema.Struct({ name: Schema.optional(Schema.String) }).pipe(Schema.Array, Schema.optional),
  env: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});

const decodeBindingData = Schema.decodeUnknownEffect(BindingData);

const describeBinding = (worker: string, sid: string, { bindings, env }: typeof BindingData.Type) => {
  const names = [...Array.flatMap(bindings ?? [], ({ name }) => Array.fromNullishOr(name)), ...Record.keys(env ?? {})];

  return Array.isArrayNonEmpty(names) ? `${worker} ${sid} (${Array.join(names, ", ")})` : `${worker} ${sid}`;
};

const identityOf = Effect.fnUntraced(function* (declared: CompiledStack<unknown>) {
  const resources = Record.values(declared.resources);

  const bindings = yield* Effect.forEach(
    Array.flatMap(Record.toEntries(declared.bindings), ([worker, bound]) =>
      Array.map(bound, ({ sid, data }) => ({ worker, sid, data })),
    ),
    ({ worker, sid, data }) => Effect.map(decodeBindingData(data), (decoded) => describeBinding(worker, sid, decoded)),
    { concurrency: 1 },
  );

  const edges = Array.flatMap(resources, ({ FQN, Props }) =>
    Array.map(
      Record.keys(Output.upstreamAny([Props, declared.bindings[FQN] ?? []])),
      (upstream) => `${FQN} after ${upstream}`,
    ),
  );

  return {
    resources: Function.pipe(
      resources,
      Array.map(({ FQN, Type }) => `${FQN} ${Type}`),
      Array.sort(Order.String),
    ),
    bindings: Array.sort(bindings, Order.String),
    edges: Array.sort(edges, Order.String),
  };
});

const sorted = (...lists: ReadonlyArray<ReadonlyArray<string>>) => Array.sort(Array.flatten(lists), Order.String);

const everyStackResources = [
  "AccountWriteKey Alchemy.Random",
  "Api Cloudflare.Worker",
  "AppSchema Drizzle.Schema",
  "Auth Cloudflare.Worker",
  "AuthHyperdrive Cloudflare.Hyperdrive",
  "AuthRuntimeGrants Pourover.AuthRuntimeGrants",
  "AuthRuntimeRestricted Planetscale.PostgresRole",
  "BetterAuthSecret Alchemy.Random",
  "Onboarding Cloudflare.Worker",
  "Onboarding.DomainBackfill Cloudflare.Workflow",
  "Onboarding.DomainBackfillRun Cloudflare.Domain.Backfill",
  "WwwApp Cloudflare.Worker",
];

const optionalResources = [
  "BackofficeAccess Cloudflare.Access.Application",
  "BackofficeGateway Cloudflare.Worker",
  "ClientMaintenance Cloudflare.Worker",
  "ClientMaintenanceKey Alchemy.Random",
  "MailSending Cloudflare.Email.SendingSubdomain",
  "WwwBackoffice Cloudflare.Worker",
];

const everyStackBindings = [
  "Api AUTH_NETWORK_RATE_LIMIT (AUTH_NETWORK_RATE_LIMIT)",
  "Api AUTH_RATE_LIMIT (AUTH_RATE_LIMIT)",
  "Api Auth (Auth)",
  "Api Auth (Auth)",
  "Api Cloudflare.Telemetry",
  "Api Onboarding (Onboarding)",
  "Auth ACCOUNT_WRITE_KEY (ACCOUNT_WRITE_KEY)",
  "Auth AuthHyperdrive (AuthHyperdrive)",
  "Auth Cloudflare.Telemetry",
  "Auth Cron(17 * * * *)",
  "Auth Mail (Mail)",
  "Auth PUBLIC_API_URL (PUBLIC_API_URL)",
  "Auth PUBLIC_APP_URL (PUBLIC_APP_URL)",
  "Onboarding ACCOUNT_WRITE_KEY (ACCOUNT_WRITE_KEY)",
  "Onboarding Auth (Auth)",
  "Onboarding Auth (Auth)",
  "Onboarding Auth (Auth)",
  "Onboarding Auth (Auth)",
  "Onboarding CaseErasureLedger (CaseErasureLedger)",
  "Onboarding Mail (Mail)",
  "Onboarding Onboarding.AccountCaseAlertsPolicy (Onboarding.AccountCaseAlertsPolicy)",
  "Onboarding Onboarding.AccountCaseAlertsPolicy (Onboarding.AccountCaseAlertsPolicy)",
  "Onboarding Onboarding.AccountCaseRetentionPolicy (Onboarding.AccountCaseRetentionPolicy)",
  "Onboarding Onboarding.AccountCaseRetentionPolicy (Onboarding.AccountCaseRetentionPolicy)",
  "Onboarding Onboarding.AccountWritePolicy (Onboarding.AccountWritePolicy)",
  "Onboarding Onboarding.AccountWritePolicy (Onboarding.AccountWritePolicy)",
  "Onboarding Onboarding.CaseErasurePolicy (Onboarding.CaseErasurePolicy)",
  "Onboarding Onboarding.CaseErasurePolicy (Onboarding.CaseErasurePolicy)",
  "Onboarding Onboarding.ClientOnboardingAggregate (Onboarding.ClientOnboardingAggregate)",
  "Onboarding Onboarding.ClientOnboardingAggregate (Onboarding.ClientOnboardingAggregate)",
  "Onboarding Onboarding.ClientProgressView (Onboarding.ClientProgressView)",
  "Onboarding Onboarding.ClientProgressView (Onboarding.ClientProgressView)",
  "Onboarding Onboarding.ClientProgressViewRun (Onboarding.ClientProgressViewRun)",
  "Onboarding Onboarding.ClientProgressViewRun (Onboarding.ClientProgressViewRun)",
  "Onboarding Onboarding.DomainBackfill (Onboarding.DomainBackfill)",
  "Onboarding Onboarding.DomainDirectory (Onboarding.DomainDirectory)",
  "Onboarding Onboarding.DomainDirectory (Onboarding.DomainDirectory)",
  "Onboarding Onboarding.ReminderDeliveryPolicy (Onboarding.ReminderDeliveryPolicy)",
  "Onboarding Onboarding.ReminderDeliveryPolicy (Onboarding.ReminderDeliveryPolicy)",
  "Onboarding Onboarding.RemindersPolicy (Onboarding.RemindersPolicy)",
  "Onboarding Onboarding.RemindersPolicy (Onboarding.RemindersPolicy)",
  "Onboarding PUBLIC_APP_URL (PUBLIC_APP_URL)",
  "WwwApp GATEWAY (GATEWAY)",
];

const backofficeSetting =
  "BACKOFFICE_OWNER_EMAIL, BACKOFFICE_ACCESS_ISSUER, BACKOFFICE_ACCESS_AUDIENCE, PUBLIC_BACKOFFICE_URL";

const optionalBindings = [
  `Auth BACKOFFICE (${backofficeSetting})`,
  "BackofficeAccess enroll:WwwBackoffice",
  "BackofficeGateway Auth (Auth)",
  "BackofficeGateway Auth (Auth)",
  `BackofficeGateway BACKOFFICE (${backofficeSetting})`,
  "BackofficeGateway Cloudflare.Telemetry",
  "ClientMaintenance Onboarding (Onboarding)",
  "Onboarding CLIENT_MAINTENANCE_CREDENTIAL_ID (CLIENT_MAINTENANCE_CREDENTIAL_ID)",
  "Onboarding CLIENT_MAINTENANCE_EXPIRES_AT (CLIENT_MAINTENANCE_EXPIRES_AT)",
  "Onboarding CLIENT_MAINTENANCE_KEY (CLIENT_MAINTENANCE_KEY)",
  "WwwBackoffice GATEWAY (GATEWAY)",
];

const everyStackEdges = [
  "Api after Auth",
  "Api after Onboarding",
  "Auth after AccountWriteKey",
  "Auth after Api",
  "Auth after AuthHyperdrive",
  "Auth after BetterAuthSecret",
  "Auth after WwwApp",
  "AuthHyperdrive after AuthRuntimeGrants",
  "AuthRuntimeGrants after AuthRuntimeRestricted",
  "Onboarding after AccountWriteKey",
  "Onboarding after Auth",
  "Onboarding after Onboarding.DomainBackfill",
  "Onboarding after WwwApp",
  "Onboarding.DomainBackfill after Onboarding",
  "Onboarding.DomainBackfillRun after Onboarding",
  "Onboarding.DomainBackfillRun after Onboarding.DomainBackfill",
  "WwwApp after Api",
];

const prodDatabaseEdges = [
  "AuthRuntimeGrants after Database",
  "AuthRuntimeRestricted after Database",
  "Database after AppSchema",
];

const optionalEdges = [
  "Auth after BackofficeAccess",
  "Auth after WwwBackoffice",
  "BackofficeAccess after WwwBackoffice",
  "BackofficeGateway after Auth",
  "BackofficeGateway after BackofficeAccess",
  "BackofficeGateway after WwwBackoffice",
  "ClientMaintenance after Onboarding",
  "Onboarding after ClientMaintenanceKey",
  "WwwBackoffice after BackofficeAccess",
  "WwwBackoffice after BackofficeGateway",
];

const stacks: ReadonlyArray<{
  readonly name: string;
  readonly stack: AnyStack;
  readonly stage: string;
  readonly env?: globalThis.Record<string, string>;
  readonly expected: { readonly resources: unknown; readonly bindings: unknown; readonly edges: unknown };
}> = [
  {
    name: "Pourover on prod",
    stack: Pourover,
    stage: "prod",
    expected: {
      resources: sorted(everyStackResources, ["Database Planetscale.PostgresDatabase"]),
      bindings: sorted(everyStackBindings),
      edges: sorted(everyStackEdges, prodDatabaseEdges),
    },
  },
  {
    name: "Pourover on dev",
    stack: Pourover,
    stage: "dev",
    expected: {
      resources: sorted(everyStackResources, ["DatabaseBranch Planetscale.PostgresBranch"]),
      bindings: sorted(everyStackBindings),
      edges: sorted(everyStackEdges, [
        "AuthRuntimeGrants after DatabaseBranch",
        "AuthRuntimeRestricted after DatabaseBranch",
        "DatabaseBranch after AppSchema",
      ]),
    },
  },
  {
    name: "Pourover on prod with every optional setting",
    stack: withEverything,
    stage: "prod",
    env: everySetting,
    expected: {
      resources: sorted(everyStackResources, ["Database Planetscale.PostgresDatabase"], optionalResources),
      bindings: sorted(everyStackBindings, optionalBindings),
      edges: sorted(everyStackEdges, prodDatabaseEdges, optionalEdges),
    },
  },
];

it.effect.each(stacks)(
  "$name declares the same resources, bindings and deploy order as before",
  ({ stack, stage, env, expected }) =>
    Effect.gen(function* () {
      const identity = yield* evaluated(stack, stage, identityOf, env);

      expect(identity).toStrictEqual(expected);
    }),
);
