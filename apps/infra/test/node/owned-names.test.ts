import * as Alchemy from "alchemy";
import type { AlchemyContext } from "alchemy/AlchemyContext";
import { createPhysicalName } from "alchemy/PhysicalName";
import { tryFindProviderRegistrationByType } from "alchemy/Provider";
import { ResourceContext } from "alchemy/ResourceContext";
import type { CompiledStack, StackEffect } from "alchemy/Stack";
import type { Stage } from "alchemy/Stage";
import { InMemoryService, State } from "alchemy/State";
import * as Array from "effect/Array";
import type * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Record from "effect/Record";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { MaintenanceCredentialId } from "@pourover/backend/onboarding/maintenance/MaintenanceAdmission";
import { listedTypes } from "@pourover/teardown/AccountListing";
import {
  Attribution,
  type NamedType,
  type NotOurs,
  couldBeGenerated,
  isRunStage,
  listedNotOurs,
  nameRules,
  namedTypes,
  parseOwnedName,
  sanitize,
} from "@pourover/teardown/OwnedName";
import { ownershipRules } from "@pourover/teardown/Ownership";

import Pourover, { composePourover } from "../../alchemy.run.ts";
import { notOurs, ownedStacks } from "../../src/ownedStacks.ts";
import { providers } from "../../src/providers.ts";
import { drill, STAGE as retentionStage } from "../account-case-retention/DrillStack.ts";
import { rotationStack, stage as rotationStage } from "../auth-hyperdrive-rotation/Fixture.ts";
import { servingStack, stage as servingStage } from "../auth-restricted-serving/Fixture.ts";
import { grantedStack, stage as runtimeGrantsStage } from "../auth-runtime-grants/Fixture.ts";
import { stage as maintenanceStage, recording, stackWith } from "../client-maintenance/DrillStack.ts";
import { authTest, composeTestStack, onboardingTest } from "../composeTestStack.ts";
import PlacementEuWorker from "../domain-placement/eu/worker.ts";
import { placement, STAGE as placementStage } from "../domain-placement/PlacementStack.ts";
import { evaluated } from "../support/evaluated.ts";
import { githubResources } from "../support/githubResources.ts";

type AnyStack = StackEffect<CompiledStack<unknown>, Config.ConfigError, Stage | AlchemyContext>;

/**
 * The per-run stage the deployed-test wrapper will mint: `t` and five base36 characters (the teardown design's
 * `TestStage`). A test stack must keep its stage on that and on the fixed stage it uses today.
 */
const runStage = "t0a1b2";

/** Every optional setting that adds a resource to `Pourover`: the backoffice, and on `prod` the mail sending zone. */
const everySetting = {
  BACKOFFICE_OWNER_EMAIL: "owner@example.test",
  BACKOFFICE_ACCESS_ISSUER: "https://pourover-test.cloudflareaccess.com",
  MAIL_ZONE_ID: "0123456789abcdef0123456789abcdef",
};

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

const composedTestStack = (name: string) =>
  Alchemy.Stack(name, { providers, state: Layer.succeed(State, InMemoryService()) }, composeTestStack());

/**
 * Every stack this repository deploys to a cloud account, in the variant that declares the most, but `PouroverGithub`,
 * whose types come from `githubResources`. Each compiles on the stage it deploys on, and its names are checked there
 * and, for a test stack, on a run stage too. `withEverything` on `prod` sets every optional setting `Pourover` reads.
 */
const deployed: ReadonlyArray<{
  readonly stack: AnyStack;
  readonly stage: string;
  readonly env?: globalThis.Record<string, string>;
  readonly checkedOn: ReadonlyArray<string>;
  /** The deployed suite that deploys a test stack, relative to `apps/infra/test`. */
  readonly suite?: string;
}> = [
  { stack: Pourover, stage: "prod", checkedOn: ["prod"] },
  { stack: Pourover, stage: "dev", checkedOn: ["dev"] },
  { stack: withEverything, stage: "prod", env: everySetting, checkedOn: ["prod", "dev"] },
  {
    stack: composedTestStack(authTest.name),
    stage: authTest.stage,
    checkedOn: [authTest.stage, runStage],
    suite: "auth.test.ts",
  },
  {
    stack: composedTestStack(onboardingTest.name),
    stage: onboardingTest.stage,
    checkedOn: [onboardingTest.stage, runStage],
    suite: "onboarding.test.ts",
  },
  {
    stack: stackWith(recording(1)),
    stage: maintenanceStage,
    checkedOn: [maintenanceStage, runStage],
    suite: "client-maintenance.test.ts",
  },
  {
    stack: rotationStack({ logins: ["A", "B"], granted: ["A", "B"], active: "B", retiring: true }),
    stage: rotationStage,
    checkedOn: [rotationStage, runStage],
    suite: "auth-hyperdrive-rotation.test.ts",
  },
  {
    stack: servingStack,
    stage: servingStage,
    checkedOn: [servingStage, runStage],
    suite: "auth-restricted-serving.test.ts",
  },
  {
    stack: grantedStack("AuthRuntime", "full"),
    stage: runtimeGrantsStage,
    checkedOn: [runtimeGrantsStage, runStage],
    suite: "auth-runtime-grants.test.ts",
  },
  {
    stack: grantedStack("AuthRuntimeNext", "full"),
    stage: runtimeGrantsStage,
    checkedOn: [runtimeGrantsStage, runStage],
    suite: "auth-runtime-grants.test.ts",
  },
  {
    stack: placement(PlacementEuWorker, "p1-eu"),
    stage: placementStage,
    checkedOn: [placementStage, runStage],
    suite: "domain-placement.test.ts",
  },
  {
    stack: drill,
    stage: retentionStage,
    checkedOn: [retentionStage, runStage],
    suite: "account-case-retention.test.ts",
  },
];

/**
 * The suites `test:deployed` runs (`apps/infra/package.json`): every test file under `apps/infra/test` outside
 * `stack/`, `local/`, `browser/`, `grants-local/`, `build/` and `node/`, relative to it.
 */
const deployedSuites = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* path.fromFileUrl(new URL("..", import.meta.url));
  const files = yield* fs.readDirectory(root, { recursive: true });

  return Function.pipe(
    files,
    Array.filter(
      (file) =>
        String.endsWith(".test.ts")(file) &&
        !Array.some(["stack/", "local/", "scenarios/", "browser/", "grants-local/", "build/", "node/"], (excluded) =>
          String.startsWith(excluded)(file),
        ),
    ),
    Array.sort(Order.String),
  );
});

type Declared = { readonly stack: string; readonly stage: string; readonly type: NamedType; readonly id: string };

const isNamed = (type: string): type is NamedType => Array.contains(namedTypes, type);

const declaredBy = ({ stack, stage, env, checkedOn }: (typeof deployed)[number]) =>
  evaluated(
    stack,
    stage,
    (compiled) =>
      Effect.succeed(
        Array.flatMap(Record.values(compiled.resources), ({ Type, LogicalId }) =>
          isNamed(Type)
            ? Array.map(checkedOn, (checked) => ({ stack: compiled.name, stage: checked, type: Type, id: LogicalId }))
            : [],
        ),
      ),
    env,
  );

const allDeclared = Effect.forEach(deployed, declaredBy, { concurrency: 1 }).pipe(
  Effect.map((declared) =>
    Array.dedupeWith(
      Array.flatten(declared),
      (a, b) => a.stack === b.stack && a.stage === b.stage && a.type === b.type && a.id === b.id,
    ),
  ),
);

const instanceId = "00112233445566778899aabbccddeeff";

/** The name Alchemy's own generator gives a resource, compiled inside a stack of that name on that stage. */
const generatedNames = (declared: ReadonlyArray<Declared>) =>
  Effect.forEach(
    Record.values(Array.groupBy(declared, ({ stack, stage }) => `${stack} ${stage}`)),
    (group) => {
      const [{ stack, stage }] = group;

      const program = Effect.forEach(
        group,
        ({ type, id }) =>
          createPhysicalName({ id, instanceId, ...nameRules[type] }).pipe(
            Effect.map((name) => ({ type, id, name })),
            Effect.provideService(ResourceContext, { logicalId: id, fqn: id, instanceId, type }),
          ),
        { concurrency: 1 },
      );

      return evaluated(
        Alchemy.Stack(stack, { providers: Layer.empty, state: Layer.succeed(State, InMemoryService()) }, program),
        stage,
        (compiled) => Effect.succeed(Array.map(compiled.output, (named) => ({ ...named, stack, stage }))),
      );
    },
    { concurrency: 1 },
  ).pipe(Effect.map(Array.flatten));

const untruncated = ({ stack, stage, type, id }: Declared) =>
  sanitize({ type, text: `${stack}-${id}-${stage}-` }).length + 16;

const byKey = Order.mapInput(
  Order.String,
  (entry: { readonly stack: string; readonly type: string; readonly id: string }) =>
    `${entry.stack} ${entry.type} ${entry.id}`,
);

describe("deployed stacks", () => {
  it.layer(NodeServices.layer)((node) => {
    node.effect("every deployed suite deploys a stack this file checks", () =>
      Effect.gen(function* () {
        const suites = yield* deployedSuites;

        const mapped = Function.pipe(
          deployed,
          Array.flatMap(({ suite }) => Array.fromNullishOr(suite)),
          Array.dedupe,
          Array.sort(Order.String),
        );

        expect(suites.length).toBeGreaterThan(0);
        expect(suites).toStrictEqual(mapped);
      }),
    );

    node.effect("the catalogue lists the stage each deployed stack deploys on, and the run stage is one", () =>
      Effect.gen(function* () {
        const unlisted = yield* Effect.forEach(
          deployed,
          ({ stack, stage, env }) =>
            evaluated(
              stack,
              stage,
              (compiled) =>
                Effect.succeed(
                  Array.some(ownedStacks, ({ name, stages }) => name === compiled.name && Array.contains(stages, stage))
                    ? []
                    : [`${compiled.name}/${stage}`],
                ),
              env,
            ),
          { concurrency: 1 },
        );

        expect(Array.flatten(unlisted)).toStrictEqual([]);
        expect(isRunStage(runStage)).toBe(true);
      }),
    );
  });
});

const githubTypes = Record.values(githubResources);

/**
 * Declared types the census does not list, because nothing of them stands in the Cloudflare or PlanetScale account on
 * its own, each with the reason. A type a stack adds must be listed by the census or named here.
 */
const leavesNothing: Readonly<globalThis.Record<string, string>> = {
  "Alchemy.Random":
    "a value generated once and kept only in Alchemy's state; its delete does nothing (alchemy/src/Random.ts)",
  "Drizzle.Schema": "generates migration files on disk; the database they run on is listed",
  "Pourover.AuthRuntimeGrants":
    "grants on a listed role in a listed branch; the administrator role it opens is deleted after and expires in 600 s (apps/backend/src/auth/GrantAdminConnection.ts:89)",
  "GrantsCloud.Consumer":
    "a test resource whose provider records each apply in memory (test/auth-runtime-grants/Fixture.ts)",
  "Cloudflare.Domain.Backfill":
    "holds no state; its run is a Workflow and a Durable Object class of the Worker that hosts them, both listed (@alchemy.run/domain/src/Cloudflare/Backfill.ts:60-65)",
  "GitHub.Secret": "an Actions secret, held by GitHub, outside the accounts the census reads",
  "GitHub.Variable": "an Actions variable, held by GitHub, outside the accounts the census reads",
};

describe("the types the census lists", () => {
  it.effect("every type a deployed stack declares is one the census lists, or one named as leaving nothing", () =>
    Effect.gen(function* () {
      const compiled = yield* Effect.forEach(
        deployed,
        ({ stack, stage, env }) =>
          evaluated(
            stack,
            stage,
            (declared) =>
              Effect.succeed(
                Array.map(Record.values(declared.resources), ({ Type }) => ({ stack: declared.name, type: Type })),
              ),
            env,
          ),
        { concurrency: 1 },
      );

      const declared = [
        ...Array.flatten(compiled),
        ...Array.map(githubTypes, (type) => ({ stack: "PouroverGithub", type })),
      ];

      const unlisted = Function.pipe(
        declared,
        Array.filter(({ type }) => !Array.contains(listedTypes, type) && !Record.has(leavesNothing, type)),
        Array.map(({ stack, type }) => `${stack}: ${type}`),
        Array.dedupe,
        Array.sort(Order.String),
      );

      expect(Array.some(declared, ({ type }) => type === "Cloudflare.Email.SendingSubdomain")).toBe(true);
      expect(unlisted).toStrictEqual([]);
    }),
  );
});

/**
 * Declared types the teardown's providers (`src/providers.ts`, the ones `teardown.ts` destroys with) cannot delete,
 * each with what deletes it instead. Alchemy refuses a stage's whole destroy plan when a row's type has no provider
 * (`alchemy/src/Plan.ts:2583-2600`), so `teardown stage` deletes nothing of such a stack and says so.
 */
const teardownCannotDelete: Readonly<globalThis.Record<string, string>> = {
  "GitHub.Secret":
    "PouroverGithub's, on live_mark; `alchemy destroy` from a checkout that holds the GitHub stack's source, with the owner's GitHub login",
  "GitHub.Variable":
    "PouroverGithub's, on live_mark; `alchemy destroy` from a checkout that holds the GitHub stack's source, with the owner's GitHub login",
  "GrantsCloud.Consumer":
    "a test resource of the runtime-grants suite, which destroys its own stack (test/auth-runtime-grants/Fixture.ts)",
};

describe("the types the teardown deletes", () => {
  it.effect("teardown's providers delete every type a deployed stack declares, but the named ones", () =>
    Effect.gen(function* () {
      const compiled = yield* Effect.forEach(
        deployed,
        ({ stack, stage, env }) =>
          evaluated(
            stack,
            stage,
            (declared) => Effect.succeed(Array.map(Record.values(declared.resources), ({ Type }) => Type)),
            env,
          ),
        { concurrency: 1 },
      );

      const types = Array.dedupe([...Array.flatten(compiled), ...githubTypes]);

      const teardown = Alchemy.Stack(
        "Teardown",
        { providers, state: Layer.succeed(State, InMemoryService()) },
        Effect.succeed({}),
      );

      const unprovided = yield* evaluated(teardown, "prod", () =>
        Effect.filter(types, (type) => Effect.map(tryFindProviderRegistrationByType(type), Option.isNone)),
      );

      expect(Array.sort(unprovided, Order.String)).toStrictEqual(
        Array.sort(Record.keys(teardownCannotDelete), Order.String),
      );
    }),
  );
});

// Widened, so any declared type name can be looked up.
const rules: Readonly<globalThis.Record<string, string>> = ownershipRules;

describe("the owners the teardown reads", () => {
  it.effect("the teardown reads the owner of every type a deployed stack declares, but the ones it cannot delete", () =>
    Effect.gen(function* () {
      const compiled = yield* Effect.forEach(
        deployed,
        ({ stack, stage, env }) =>
          evaluated(
            stack,
            stage,
            (declared) => Effect.succeed(Array.map(Record.values(declared.resources), ({ Type }) => Type)),
            env,
          ),
        { concurrency: 1 },
      );

      const unread = Function.pipe(
        Array.dedupe([...Array.flatten(compiled), ...githubTypes]),
        Array.filter((type) => !Record.has(rules, type)),
        Array.sort(Order.String),
      );

      expect(unread).toStrictEqual(Array.sort(Record.keys(teardownCannotDelete), Order.String));
    }),
  );
});

describe("generated names", () => {
  it.effect("no generated name is cut, so every name keeps its stage", () =>
    Effect.gen(function* () {
      const declared = yield* allDeclared;
      const named = yield* generatedNames(declared);

      const cut = Function.pipe(
        named,
        Array.filter((entry) => untruncated(entry) > nameRules[entry.type].maxLength),
        Array.map(({ stack, stage, type, id, name }) => `${stack}/${stage} ${type} ${id}: ${name}`),
      );

      expect(cut).toStrictEqual([]);
    }),
  );

  it.effect("the catalogue lists every generated name each deployed stack declares, and no other", () =>
    Effect.gen(function* () {
      const declared = yield* allDeclared;

      const compiled = Function.pipe(
        declared,
        Array.map(({ stack, type, id }) => ({ stack, type, id })),
        Array.dedupeWith((a, b) => a.stack === b.stack && a.type === b.type && a.id === b.id),
        Array.sort(byKey),
      );

      const catalogued = Function.pipe(
        ownedStacks,
        Array.filter(({ name }) => name !== "PouroverGithub"),
        Array.flatMap(({ name, resources }) => Array.map(resources, ({ type, id }) => ({ stack: name, type, id }))),
        Array.dedupeWith((a, b) => a.stack === b.stack && a.type === b.type && a.id === b.id),
        Array.sort(byKey),
      );

      expect(compiled).toStrictEqual(catalogued);
    }),
  );

  it.effect("every generated name parses back to its stack, logical id and stage", () =>
    Effect.gen(function* () {
      const declared = yield* allDeclared;
      const named = yield* generatedNames(declared);

      const misread = Array.flatMap(named, ({ stack, stage, type, id, name }) =>
        Attribution.$match(parseOwnedName({ type, name, stacks: ownedStacks }), {
          Owned: (owned) =>
            owned.stack === stack && owned.id === id && owned.stage === sanitize({ type, text: stage })
              ? []
              : [`${name} read as ${owned.stack}/${owned.stage} ${owned.id}`],
          Unattributed: () => [`${name} is unattributed`],
          Foreign: () => [`${name} is foreign`],
        }),
      );

      expect(named.length).toBeGreaterThan(0);
      expect(misread).toStrictEqual([]);
    }),
  );
});

describe("names that are not ours", () => {
  it.effect.each([
    ["Cloudflare.Worker", "acme-api"],
    ["Cloudflare.Worker", "globex-app-auth-dev-abcdefghijklmnop"],
    ["Cloudflare.Worker", "alchemy-state-store"],
    ["Planetscale.PostgresBranch", "main"],
    ["Cloudflare.KV.Namespace", "Pourover2-MailRecords-dev-abcdefghijklmnop"],
  ] as const)("%s %s is not claimed", ([type, name]) =>
    Effect.sync(() => {
      const read = parseOwnedName({ type, name, stacks: ownedStacks });

      expect(Attribution.$is("Owned")(read)).toBe(false);
    }),
  );

  it.effect("no entry of the not-ours list matches a name this catalogue generates", () =>
    Effect.gen(function* () {
      const declared = yield* allDeclared;
      const named = yield* generatedNames(declared);

      // An entry found here would hide a name of ours that a provider cut or a stack the catalogue lost.
      const hiding = (list: ReadonlyArray<NotOurs>) =>
        Array.flatMap(named, ({ name }) =>
          Array.fromOption(Option.map(listedNotOurs({ name, notOurs: list }), ({ text }) => `${text} matches ${name}`)),
        );

      expect(hiding(notOurs)).toStrictEqual([]);
      // The check reads every generated name: a prefix every test stack's names start with is caught.
      expect(hiding([{ match: "prefix", text: "pv", reason: "planted" }]).length).toBeGreaterThan(0);
    }),
  );

  it.effect("Alchemy's generator makes no name, cut or not, that the not-ours list may read", () =>
    Effect.gen(function* () {
      const declared = yield* allDeclared;

      // A stack the catalogue does not list, with an id long enough that every type's name is cut.
      const dropped = Array.map(namedTypes, (type) => ({
        stack: "PvDroppedStack",
        stage: runStage,
        type,
        id: "AnIdLongEnoughThatAlchemyCutsEveryNameItGeneratesForThisResource",
      }));

      const named = yield* generatedNames([...declared, ...dropped]);

      const readable = Function.pipe(
        named,
        Array.filter(({ type, name }) => !couldBeGenerated({ type, name })),
        Array.map(({ type, name }) => `${type} ${name}`),
      );

      const cut = Array.filter(named, ({ type, name }) => name.length === nameRules[type].maxLength);

      expect(readable).toStrictEqual([]);
      // The check reads cut names too: one of each type.
      expect(Array.dedupe(Array.map(cut, ({ type }) => type)).length).toBe(namedTypes.length);
    }),
  );

  it.effect("a name cut before this rename is listed as unattributed, never as some stage's", () =>
    Effect.sync(() => {
      // Deployed on 2026-11-13 for the client-maintenance drill, before its stack was renamed.
      const read = parseOwnedName({
        type: "Cloudflare.Worker",
        name: "pouroverclientmaintenancedrillctpih72jv6ow5a6vxqqu3fwk",
        stacks: ownedStacks,
      });

      expect(read).toStrictEqual(Attribution.Unattributed());
    }),
  );
});
