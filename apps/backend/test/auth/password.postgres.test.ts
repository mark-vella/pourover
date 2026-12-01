import * as Alchemy from "alchemy";
import { sql } from "drizzle-orm";
import * as DrizzlePg from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import { Pool } from "pg";

import type { Database } from "@alchemy.run/better-auth";
import { describe, it } from "@effect/vitest";

import { relations } from "@pourover/db/schema";

import { authDatabase } from "../../src/auth/authDatabase.ts";
import {
  changeEndsOtherSessions,
  changeEndsResetLinks,
  changeRefusedWhenLinkDeleteFails,
  changeRefusedWhenSessionReadFails,
  changeRefusesWrongPassword,
  changeWhoseSessionCreateFails,
  changeWithoutCredentialAccount,
  changeWithoutPasswordKeepsResetLinks,
  resetAfterDeletion,
  resetEndsEarlierLinks,
  resetEndsEverySession,
  resetKeepsUnverified,
  resetLogsNoToken,
  resetRefusesExpiredLink,
  resetRequestRevealsNothing,
  resetWhosePasswordWriteFails,
  signUpWhoseAccountWriteFails,
} from "../support/passwordScenarios.ts";

/**
 * A migrated, emptied database under the adapter the auth Worker uses (`authDatabase`), on a pool of one connection as
 * deployed (`@alchemy.run/sql/src/PostgresDriver.ts:57`), so a query that skips the transaction fails on the timeout.
 */
const postgresDatabase = Layer.unwrap(
  Effect.gen(function* () {
    const url = yield* Config.Redacted("POUROVER_TEST_POSTGRES_URL");
    const path = yield* Path.Path;
    const migrations = yield* path.fromFileUrl(new URL("../../../../packages/db/migrations", import.meta.url));

    const pool = yield* Effect.acquireRelease(
      Effect.sync(() => new Pool({ connectionString: Redacted.value(url), max: 1, connectionTimeoutMillis: 2_000 })),
      (opened) => Effect.promise(() => opened.end()),
    );

    const db = DrizzlePg.drizzle({ client: pool, relations });

    yield* Effect.promise(() => migrate(db, { migrationsFolder: migrations }));
    yield* Effect.promise(() => db.execute(sql`TRUNCATE "user", "verification" CASCADE`));

    return authDatabase(Effect.succeed(db));
  }),
).pipe(Layer.provide(Path.layer));

const onPostgres = <A, E, R>(scenario: Effect.Effect<A, E, R | Database | Alchemy.RuntimeContext>) =>
  scenario.pipe(Effect.provide([postgresDatabase, Alchemy.RuntimeContext.phantom]));

describe("password change and reset on Postgres", () => {
  it.effect("changing the password ends every other session", () => onPostgres(changeEndsOtherSessions));

  it.effect("a wrong current password changes nothing", () => onPostgres(changeRefusesWrongPassword));

  it.effect("a reset through the mailed link ends every session, once", () => onPostgres(resetEndsEverySession));

  it.effect("an expired reset link resets nothing", () => onPostgres(resetRefusesExpiredLink));

  it.effect("a completed reset ends the user's other reset links", () => onPostgres(resetEndsEarlierLinks));

  it.effect("a changed password ends the user's reset links", () => onPostgres(changeEndsResetLinks));

  it.effect("a change whose link delete fails changes nothing", () => onPostgres(changeRefusedWhenLinkDeleteFails));

  it.effect("a session without the password ends no reset link", () =>
    onPostgres(changeWithoutPasswordKeepsResetLinks),
  );

  it.effect("a change whose session read fails is refused", () => onPostgres(changeRefusedWhenSessionReadFails));

  it.effect("an account with no password gets Better Auth's own answer", () =>
    onPostgres(changeWithoutCredentialAccount),
  );

  it.effect("no log line holds a reset token", () => onPostgres(resetLogsNoToken));

  it.effect("a reset request answers and logs alike for every address", () => onPostgres(resetRequestRevealsNothing));

  it.effect("a reset leaves an unverified sign-up unverified", () => onPostgres(resetKeepsUnverified));

  it.effect("a link mailed before the account was deleted resets nothing", () => onPostgres(resetAfterDeletion));

  it.effect("a reset whose password write fails rolls back whole", () => onPostgres(resetWhosePasswordWriteFails));

  it.effect("a sign-up whose account write fails rolls back whole", () => onPostgres(signUpWhoseAccountWriteFails));

  it.effect("a change whose new session fails rolls back whole", () => onPostgres(changeWhoseSessionCreateFails));
});
