import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";

import * as Drizzle from "@alchemy.run/drizzle";
import * as Planetscale from "@alchemy.run/planetscale";

import { deployStage } from "./StageSettings.ts";

const AppSchema = Drizzle.Schema("AppSchema", {
  schema: "../../packages/db/src/schema/relationships.ts",
  out: "../../packages/db/migrations",
});

const prod = Effect.gen(function* () {
  const migrations = yield* AppSchema;

  // Two guards, lifted together only by `pnpm teardown prod` (`docs/guides/database.md` section 4). PlanetScale's flag
  // refuses the database's delete, and only once Alchemy has deleted what depends on it. `protect()` refuses the whole
  // destroy or replacement plan before anything is deleted (`alchemy/src/Plan.ts:2674-2716`).
  const database = yield* Planetscale.PostgresDatabase("Database", {
    region: { slug: "eu-central" },
    clusterSize: "PS_5",
    replicas: 0,
    deletionProtection: true,
    migrations,
  }).pipe(RemovalPolicy.protect());

  return { database, branch: "main" as const, branchName: "main" };
});

const dev = Effect.gen(function* () {
  const database = yield* Planetscale.PostgresDatabase.ref("Database", { stack: "Pourover", stage: "prod" });
  const migrations = yield* AppSchema;

  const branch = yield* Planetscale.PostgresBranch("DatabaseBranch", {
    database,
    parentBranch: "main",
    migrations,
  });

  return { database, branch, branchName: branch.name };
});

export const Database = Effect.gen(function* () {
  const stage = yield* deployStage;

  return yield* Match.value(stage).pipe(
    Match.when("prod", () => prod),
    Match.when("dev", () => dev),
    Match.exhaustive,
  );
});

export type DatabaseHandles = Effect.Success<typeof Database>;
