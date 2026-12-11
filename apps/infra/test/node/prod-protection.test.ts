import * as Alchemy from "alchemy";
import * as Alchemist from "alchemy/Alchemist";
import type { AlchemyContext } from "alchemy/AlchemyContext";
import { LoggingCli } from "alchemy/Cli/LoggingCli";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import type { CompiledStack, StackEffect } from "alchemy/Stack";
import type { Stage } from "alchemy/Stage";
import { InMemoryService, State } from "alchemy/State";
import type { ResourceState } from "alchemy/State/ResourceState";
import * as Array from "effect/Array";
import type * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import Pourover, { composePourover } from "../../alchemy.run.ts";
import { providers } from "../../src/providers.ts";
import { type DeployStage, stageSettings } from "../../src/StageSettings.ts";
import { composeTestStack } from "../composeTestStack.ts";
import { evaluated } from "../support/evaluated.ts";
import { temporaryAlchemyContext } from "../support/temporaryAlchemyContext.ts";

const policies = <A>(stack: StackEffect<CompiledStack<A>, Config.ConfigError, Stage | AlchemyContext>, stage: string) =>
  evaluated(stack, stage, (declared) =>
    Effect.succeed(
      Function.pipe(
        Record.values(declared.resources),
        Array.filter((resource) => resource.RemovalPolicy === "protect"),
        Array.map((resource) => resource.FQN),
        Array.sort(Order.String),
      ),
    ),
  );

const testStack = Alchemy.Stack(
  "PvAuthTest",
  { providers, state: Layer.succeed(State, InMemoryService()) },
  composeTestStack(),
);

describe("prod's protection, by stage", () => {
  it.effect("protects the database and the Onboarding Worker on prod, and nothing on dev or a test stack", () =>
    Effect.gen(function* () {
      const prod = yield* policies(Pourover, "prod");
      const dev = yield* policies(Pourover, "dev");
      const test = yield* policies(testStack, "dev");

      expect(prod).toStrictEqual([
        "AlchemyDomainMigrationEu",
        "Database",
        "Onboarding",
        "Onboarding.DomainBackfill",
        "Onboarding.DomainBackfillRun",
      ]);
      expect(dev).toStrictEqual([]);
      expect(test).toStrictEqual([]);
    }),
  );
});

class FakeRefused extends Schema.TaggedError<FakeRefused, { readonly brand: unique symbol }>()("FakeRefused", {
  message: Schema.String,
}) {}

interface Fake extends Resource<string, {}, { readonly url: string; readonly name: string }> {}

/**
 * A provider for each type the prod stack declares, which creates nothing and records each delete. The database's
 * delete fails as PlanetScale's does while its own protection is on (`@alchemy.run/planetscale/src/Util.ts:45-68`).
 */
const recording = (types: ReadonlyArray<string>, deleted: globalThis.Array<string>) =>
  Function.pipe(
    types,
    Array.map((type) =>
      Provider.succeed(Resource<Fake>(type), {
        // The Workers bind each other, so a deploy pre-creates them (`alchemy/src/Plan.ts`, `UnsatisfiedResourceCycle`).
        precreate: (input) => Effect.succeed({ url: `https://${input.fqn}.example.test`, name: input.fqn }),
        reconcile: (input) => Effect.succeed({ url: `https://${input.fqn}.example.test`, name: input.fqn }),
        delete: (input) =>
          type === "Planetscale.PostgresDatabase"
            ? FakeRefused.make({ message: `Planetscale database "${input.fqn}" has deletion protection enabled.` })
            : Effect.sync(() => {
                deleted.push(input.fqn);
              }),
      }),
    ),
    Array.reduce(Layer.empty, (merged, layer) => Layer.merge(merged, layer)),
  );

const services = Layer.mergeAll(
  // Provided, not merged: Alchemist's `AlchemyContextLive` reads its folder from this context, so nothing lands in
  // apps/infra/.alchemy (test/support/temporaryAlchemyContext.ts).
  Alchemist.layer().pipe(Layer.provideMerge(temporaryAlchemyContext.pipe(Layer.provide(NodeServices.layer)))),
  NodeServices.layer,
  LoggingCli.pipe(Layer.provide(NodeServices.layer)),
);

/**
 * Deploys prod's program in memory over providers that create nothing, so the state rows are the ones a real deploy
 * stores, policies and dependencies included (`alchemy/src/Apply.ts:746-754`), then runs a plain destroy of them:
 * Alchemy's own destroy plan and apply, as `alchemy destroy --stage prod --yes` runs them
 * (`alchemy/src/Cli/commands/deploy.ts:184-218`), with nothing lifted.
 * `protect` false deploys the stack as it was before this change, by turning every declared policy into `destroy`.
 */
const plainDestroy = Effect.fnUntraced(function* (input: { readonly protect: boolean }) {
  const types = yield* evaluated(Pourover, "prod", (declared) =>
    Effect.succeed(
      Function.pipe(
        Record.values(declared.resources),
        Array.map((resource) => resource.Type),
        Array.dedupe,
      ),
    ),
  );

  const store: globalThis.Record<string, globalThis.Record<string, globalThis.Record<string, ResourceState>>> = {};
  const deleted: globalThis.Array<string> = [];
  const fakes = recording(types, deleted);
  const state = Layer.succeed(State, InMemoryService(store));
  const stage: DeployStage = "prod";

  const program = Alchemy.Stack("Pourover", { providers: fakes, state }, composePourover(stageSettings[stage]));

  yield* Effect.scoped(
    Effect.gen(function* () {
      // Alchemy's build reads the process environment and a `.env` file under it, not a provided ConfigProvider.
      const fs = yield* FileSystem.FileSystem;
      const envFile = yield* fs.makeTempFileScoped({ suffix: ".env" });

      yield* fs.writeFileString(envFile, "MAIL_FROM=noreply@example.com\n");

      const plan = yield* Alchemist.plan({ stack: program, stage, operation: "deploy", envFile });

      yield* Alchemist.apply(plan);
    }),
  );

  const deployed = store["Pourover"]?.["prod"] ?? {};

  if (!input.protect) {
    store["Pourover"] = { prod: Record.map(deployed, (row) => ({ ...row, removalPolicy: "destroy" as const })) };
  }

  const rows = Record.keys(deployed);
  // The stack rebuilt by name with no program, as `alchemy destroy` builds it (`alchemy/src/Alchemist/Operations.ts:267-276`).
  const target = Alchemy.Stack("Pourover", { providers: fakes, state }, Effect.succeed({}));

  const exit = yield* Effect.gen(function* () {
    const plan = yield* Alchemist.plan({ stack: target, stage, operation: "destroy" });

    yield* Alchemist.apply(plan);
  }).pipe(Effect.scoped, Effect.exit);

  return { exit, rows, deleted, left: Record.keys(store["Pourover"]?.["prod"] ?? {}) };
}, Effect.scoped);

describe("a plain destroy of prod", () => {
  it.layer(services)((destroying) => {
    destroying.effect("is refused before its first delete", () =>
      Effect.gen(function* () {
        const { exit, rows, deleted, left } = yield* plainDestroy({ protect: true });

        expect(rows.length).toBe(14);
        expect(Exit.isFailure(exit)).toBe(true);
        expect(Option.map(Exit.findErrorOption(exit), (error) => error.message)).toStrictEqual(
          Option.some(expect.stringContaining("protected by RemovalPolicy.protect()")),
        );
        expect(deleted).toStrictEqual([]);
        expect(left.length).toBe(14);
      }),
    );

    destroying.effect(
      "without the protection, deletes 12 of 14 before PlanetScale's flag stops it, as it deleted 11 of 13 on 13 November",
      () =>
        Effect.gen(function* () {
          const { exit, deleted, left } = yield* plainDestroy({ protect: false });

          expect(Exit.isFailure(exit)).toBe(true);
          expect(deleted.length).toBe(12);
          expect(Array.sort(left, Order.String)).toStrictEqual(["AppSchema", "Database"]);
        }),
    );
  });
});
