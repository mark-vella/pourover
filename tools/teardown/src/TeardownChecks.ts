import { isResourceState } from "alchemy/State";
import * as Array from "effect/Array";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { type CensusReport, Leftover } from "./Census.ts";
import { type StoredRow, leftoverLine, stageOf } from "./CensusRun.ts";
import type { CloudType, OwnedStack } from "./OwnedName.ts";

/** The stack and stage that hold the production database, and the database's logical id. */
export type Production = { readonly stack: string; readonly stage: string; readonly database: string };

/** Why the catalogue cannot be the one `production` names, if it cannot. */
export const productionProblem = ({
  production,
  stacks,
}: {
  readonly production: Production;
  readonly stacks: ReadonlyArray<OwnedStack>;
}): Option.Option<string> => {
  const stack = Array.findFirst(stacks, ({ name }) => name === production.stack);

  const declares = Option.exists(
    stack,
    ({ stages, resources }) =>
      Array.contains(stages, production.stage) &&
      Array.some(resources, ({ type, id }) => type === "Planetscale.PostgresDatabase" && id === production.database),
  );

  return declares
    ? Option.none()
    : Option.some(
        `the catalogue has no stack ${production.stack} on stage ${production.stage} that declares the database ${production.database}`,
      );
};

/**
 * Whether a stack's objects on another stage hold up the production teardown: every test stack, which branches the
 * production database, and every stack that also deploys on the production stage, such as its `dev`, which branches it
 * too. A standing stack that never deploys there, such as the pull request media bucket's, does not.
 */
const holdsUp = (stack: Option.Option<OwnedStack>, production: Production) =>
  Option.match(stack, {
    onNone: () => true,
    onSome: ({ stages, standingStages }) =>
      Array.contains(stages, production.stage) || Array.isReadonlyArrayEmpty(standingStages),
  });

/**
 * What must go before the production stage may: by the census's own reading, every state row and every standing object
 * of a stack that holds it up on another stage, and everything the census reports as left over on any other stage,
 * unattributed objects included, because the census cannot say they do not depend on it.
 */
export const blockers = ({
  report,
  rows,
  stacks,
  production,
}: {
  readonly report: CensusReport;
  readonly rows: ReadonlyArray<StoredRow>;
  readonly stacks: ReadonlyArray<OwnedStack>;
  readonly production: Production;
}): ReadonlyArray<string> => {
  const catalogued = (name: string) => Array.findFirst(stacks, (stack) => stack.name === name);
  const elsewhere = (stage: string) => stage !== production.stage;

  return [
    ...Function.pipe(
      rows,
      Array.filter(({ stack, stage }) => elsewhere(stage) && holdsUp(catalogued(stack), production)),
      Array.map(({ stack, stage, fqn }) => `stands  ${stage}  state row  ${stack} ${fqn}`),
    ),
    ...Function.pipe(
      report.standing,
      Array.filter(({ stack, stage }) => elsewhere(stage) && holdsUp(catalogued(stack), production)),
      Array.map(({ stack, stage, type, name }) => `stands  ${stage}  ${type}  ${name}  (${stack})`),
    ),
    // A row of a catalogued stack is listed above; a row the census reports of a stack it does not list is not.
    ...Function.pipe(
      report.leftovers,
      Array.filter(
        (leftover) =>
          !Option.contains(stageOf(leftover), production.stage) &&
          !(Leftover.$is("Row")(leftover) && Option.isSome(catalogued(leftover.stack))),
      ),
      Array.map(leftoverLine),
    ),
  ];
};

/** What a teardown of each type deletes for good, in plain words. */
const goesForGood: Record<CloudType, (name: string) => string> = {
  "Planetscale.PostgresDatabase": (name) => `database ${name}, with every branch, table and row in it`,
  "Planetscale.PostgresBranch": (name) => `database branch ${name}, with its data`,
  "Planetscale.PostgresRole": (name) => `database role ${name} and its password`,
  "Cloudflare.DurableObjectNamespace": (name) => `Durable Object namespace ${name}, with all of its stored data`,
  "Cloudflare.KV.Namespace": (name) => `KV namespace ${name}, with every key in it`,
  "Cloudflare.R2.Bucket": (name) => `R2 bucket ${name}, with every object in it`,
  "Cloudflare.Workflow": (name) => `Workflow ${name}, with every instance of it`,
  "Cloudflare.Worker": (name) => `Worker ${name}`,
  "Cloudflare.Hyperdrive": (name) => `Hyperdrive ${name}`,
  "Cloudflare.Access.Application": (name) => `Access application ${name}`,
  "Cloudflare.Email.SendingSubdomain": (name) => `sending subdomain ${name}`,
};

/** Rows of this type hold a value that exists nowhere but in Alchemy's state (`alchemy/src/Random.ts`). */
const stateOnlyType = "Alchemy.Random";

/**
 * What a production teardown deletes for good and what it leaves, read from the census and the state rows: every
 * object of the production stack and stage the census found standing, every secret that exists only in its state, and
 * what stays because the destroy cannot reach it.
 */
export const forGoodLines = ({
  report,
  rows,
  production,
}: {
  readonly report: CensusReport;
  readonly rows: ReadonlyArray<StoredRow>;
  readonly production: Production;
}): ReadonlyArray<string> => {
  const isProduction = ({ stack, stage }: { readonly stack: string; readonly stage: string }) =>
    stack === production.stack && stage === production.stage;

  const byName = Order.mapInput(Order.String, (line: string) => line);

  const deleted = Function.pipe(
    report.standing,
    Array.filter(isProduction),
    Array.map(({ type, name }) => `  goes for good  ${goesForGood[type](name)}`),
    Array.sort(byName),
  );

  const secrets = Function.pipe(
    rows,
    Array.filter((row) => isProduction(row) && isResourceState(row.row) && row.row.resourceType === stateOnlyType),
    Array.map(({ fqn }) => `  goes for good  secret ${fqn}, kept only in Alchemy's state; a deploy mints a new one`),
    Array.sort(byName),
  );

  const unreached = Function.pipe(
    report.leftovers,
    Array.filter((leftover) => Option.contains(stageOf(leftover), production.stage)),
    Array.map((leftover) => `  stays  ${leftoverLine(leftover)}: no state row, so the destroy cannot delete it`),
  );

  const kept = Function.pipe(
    report.standing,
    Array.filter((object) => !isProduction(object)),
    Array.map(({ stack, stage, type, name }) => `  stays  ${stage}  ${type}  ${name}  (${stack})`),
    Array.sort(byName),
  );

  return [
    `teardown prod deletes stage ${production.stage} of ${production.stack}. Nothing below can be brought back:`,
    ...deleted,
    ...secrets,
    "It leaves:",
    "  stays  the account's shared Alchemy state store",
    ...kept,
    ...unreached,
  ];
};

// What a PlanetScale database's state row holds once created (`PostgresDatabaseAttributes`,
// `@alchemy.run/planetscale/src/Postgres/PostgresDatabase.ts:422-441`).
const DatabaseRow = Schema.Struct({ name: Schema.NonEmptyString, organization: Schema.NonEmptyString });

/**
 * The production database's name and organization from its state row: `None` when the row is gone, such as after a
 * teardown that deleted it and then stopped; a failure when a row is there and does not hold them.
 */
export const productionDatabase = ({
  rows,
  production,
}: {
  readonly rows: ReadonlyArray<StoredRow>;
  readonly production: Production;
}): Result.Result<Option.Option<typeof DatabaseRow.Type>, string> =>
  Option.match(
    Array.findFirst(
      rows,
      ({ stack, stage, fqn }) =>
        stack === production.stack && stage === production.stage && fqn === production.database,
    ),
    {
      onNone: () => Result.succeed(Option.none()),
      onSome: ({ row }) =>
        Option.match(isResourceState(row) ? Schema.decodeUnknownOption(DatabaseRow)(row.attr) : Option.none(), {
          onNone: () =>
            Result.fail(
              `the state row ${production.stack}/${production.stage}/${production.database} does not hold the database's name, so it cannot be confirmed`,
            ),
          onSome: (database) => Result.succeed(Option.some(database)),
        }),
    },
  );
