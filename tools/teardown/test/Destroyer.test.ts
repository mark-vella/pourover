import * as Alchemist from "alchemy/Alchemist";
import { LoggingCli } from "alchemy/Cli/LoggingCli";
import { InMemoryService, State } from "alchemy/State";
import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { type AccountListingService, readScan } from "../src/AccountListing.ts";
import { Deletion } from "../src/Deletion.ts";
import { Destroyer } from "../src/Destroyer.ts";
import { instanceId, notOursSending, production, stacks, suffix } from "./support/catalogue.ts";
import type { Fixture, FixtureRow } from "./support/fixture.ts";
import { type World, destroyerOf, listingOf, logins, protectionOf, worldOf } from "./support/world.ts";

const workerRow = (stage: string, id: string, policy: "destroy" | "protect" = "destroy"): FixtureRow => ({
  stack: "Pourover",
  stage,
  fqn: id,
  type: "Cloudflare.Worker",
  instanceId,
  attr: { workerName: `pourover-${String.toLowerCase(id)}-${stage}-${suffix}` },
  removalPolicy: policy,
});

const objectOf = (row: FixtureRow) => ({ type: "Cloudflare.Worker" as const, name: row.attr?.["workerName"] ?? "" });

/** `Pourover` on `dev` and on `prod`, with the given rows on each. */
const account = (rows: ReadonlyArray<FixtureRow>): Fixture => ({
  objects: Array.map(rows, objectOf),
  rows,
  failures: [],
});

/** The real destroy over `world`, with every lift written down, and a function that runs an effect against it. */
const destroyIn = (world: World, listing: AccountListingService = listingOf(world)) => {
  const lifts: globalThis.Array<string> = [];
  const fake = protectionOf(world);

  const layer = destroyerOf({
    world,
    state: Layer.succeed(State, InMemoryService(world.state)),
    catalogue: { stacks, notOursSending, production },
    protection: {
      lift: (input) =>
        Effect.andThen(
          Effect.sync(() => lifts.push(input.database)),
          fake.lift(input),
        ),
      protect: fake.protect,
    },
    listing,
  }).pipe(Layer.provide(Layer.mergeAll(Alchemist.layer(), LoggingCli.pipe(Layer.provide(NodeServices.layer)))));

  // The destroyer the layer builds, in the test's own scope.
  const destroyer = Effect.map(Layer.build(layer), (context) => Context.get(context, Destroyer));

  return { lifts, destroyer };
};

const dev = Deletion.ofStage({ stage: "dev", typed: "dev", confirm: "dev", production: "prod" });

const devDeletion = Result.getOrThrowWith(dev, (message) => new globalThis.Error(message));

const fqnsOf = (world: World, stage: string) =>
  Function.pipe(Record.keys(world.state["Pourover"]?.[stage] ?? {}), Array.sort(Order.String));

// Each case runs Alchemy's plan and apply in this process, over fake providers and in-memory state.
describe("Destroyer", { timeout: 30_000 }, () => {
  it.effect("destroys only the stage its deletion names, even of a stack that also stands on prod", () =>
    Effect.gen(function* () {
      const rows = [workerRow("dev", "Auth"), workerRow("prod", "Auth"), workerRow("prod", "Onboarding", "protect")];
      const world = worldOf(account(rows));
      const { lifts, destroyer: built } = destroyIn(world);

      const destroyer = yield* built;
      const prepared = yield* destroyer.prepareStage({ deletion: devDeletion, stacks: ["Pourover"] });
      const outcomes = yield* destroyer.apply({ prepared, approved: true });

      expect(Array.map(outcomes, ({ stack, outcome }) => `${stack} ${outcome._tag}`)).toStrictEqual([
        "Pourover Destroyed",
      ]);
      expect(fqnsOf(world, "dev")).toStrictEqual([]);
      expect(fqnsOf(world, "prod")).toStrictEqual(["Auth", "Onboarding"]);
      expect(Array.map(world.objects, ({ name }) => name)).toStrictEqual([
        `pourover-auth-prod-${suffix}`,
        `pourover-onboarding-prod-${suffix}`,
      ]);
      expect(lifts).toStrictEqual([]);
    }),
  );

  it.effect("lifts no protection for a stage's deletion: a protected row refuses its plan, and nothing goes", () =>
    Effect.gen(function* () {
      const rows = [workerRow("dev", "Auth"), workerRow("dev", "Onboarding", "protect")];
      const world = worldOf(account(rows));
      const { lifts, destroyer: built } = destroyIn(world);

      const destroyer = yield* built;
      const exit = yield* Effect.exit(destroyer.prepareStage({ deletion: devDeletion, stacks: ["Pourover"] }));

      expect(Exit.isFailure(exit)).toBe(true);
      expect(
        Exit.findErrorOption(exit).pipe(
          Option.map((error) => error.message),
          Option.getOrElse(() => ""),
        ),
      ).toContain("protected by RemovalPolicy.protect()");
      expect(fqnsOf(world, "dev")).toStrictEqual(["Auth", "Onboarding"]);
      expect(world.objects).toHaveLength(2);
      expect(world.begun).toStrictEqual([]);
      expect(lifts).toStrictEqual([]);
    }),
  );

  it.effect("refuses a production destroy whose database is not the one confirmed", () =>
    Effect.gen(function* () {
      const rows: ReadonlyArray<FixtureRow> = [
        workerRow("prod", "Auth"),
        {
          stack: "Pourover",
          stage: "prod",
          fqn: "Database",
          type: "Planetscale.PostgresDatabase",
          instanceId,
          attr: { name: `pourover-database-prod-${suffix}`, organization: "acme" },
          removalPolicy: "protect",
        },
      ];

      const world = worldOf({ ...account(rows), deletionProtected: [`pourover-database-prod-${suffix}`] });
      const { lifts, destroyer: built } = destroyIn(world);

      // Confirmed while the row was gone; the row is back by the time the destroy plans.
      const confirmed = Result.getOrThrowWith(
        Deletion.ofProduction({ stage: "prod", typed: "prod", database: Option.none() }),
        (message) => new globalThis.Error(message),
      );

      const destroyer = yield* built;
      const exit = yield* Effect.exit(destroyer.prepareProduction({ deletion: confirmed }));

      expect(Exit.findErrorOption(exit).pipe(Option.map((error) => error.message))).toStrictEqual(
        Option.some(
          `the destroy of Pourover on prod would delete pourover-database-prod-${suffix}, not the database confirmed, no database.`,
        ),
      );
      expect(fqnsOf(world, "prod")).toStrictEqual(["Auth", "Database"]);
      expect(lifts).toStrictEqual([]);
    }),
  );

  // The listing is the scan's: an object of a type deleted by an id, answered without it, makes it fail.
  it.effect.each([
    ["Cloudflare.Hyperdrive", { name: `pourover-authhyperdrive-dev-${suffix}` }, "hyperdriveId"],
    ["Cloudflare.KV.Namespace", { title: "acme-sessions" }, "namespaceId"],
    ["Cloudflare.Access.Application", { name: `pourover-backofficeaccess-dev-${suffix}` }, "applicationId"],
    ["Planetscale.PostgresRole", { name: `pourover-authruntimerestricted-dev-${suffix}` }, "id"],
  ] as const)(
    "refuses before any delete when the account lists a %s without its id",
    ([providerId, attributes, field]) =>
      Effect.gen(function* () {
        const world = worldOf(account([workerRow("dev", "Auth")]));

        const listing: AccountListingService = {
          list: Effect.fromResult(
            readScan({ requested: [], asked: [], resources: [{ providerId, attributes }], failures: [] }),
          ).pipe(Effect.map((objects) => ({ objects, logins }))),
        };

        const { destroyer: built } = destroyIn(world, listing);
        const destroyer = yield* built;
        const exit = yield* Effect.exit(destroyer.prepareStage({ deletion: devDeletion, stacks: ["Pourover"] }));

        expect(Exit.findErrorOption(exit).pipe(Option.map((error) => error._tag))).toStrictEqual(
          Option.some("DestroyNotPlanned"),
        );
        expect(
          Exit.findErrorOption(exit).pipe(
            Option.map((error) => error.message),
            Option.getOrElse(() => ""),
          ),
        ).toContain(`a listed object without ${field}, the key its delete acts on`);
        expect(world.begun).toStrictEqual([]);
        expect(fqnsOf(world, "dev")).toStrictEqual(["Auth"]);
      }),
  );
});
