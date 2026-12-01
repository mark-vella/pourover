import type * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";

import { Database } from "@alchemy.run/better-auth";
import { type DB, drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";

import { account, session, user, verification } from "@pourover/db/schema";

/**
 * Better Auth's storage on Postgres through Drizzle, with `transaction: true`, so each of Better Auth's grouped writes,
 * such as a reset's spent token, ended sessions and new password, commits together or not at all. Alchemy's `Drizzle`
 * layer passes no `transaction` (`@alchemy.run/better-auth/src/Drizzle.ts:82-87`), and the adapter's default is none
 * (`@better-auth/drizzle-adapter/dist/relations-v2/index.mjs:544-555` at 1.7.10).
 */
export const authDatabase = (
  database: Effect.Effect<DB, never, Alchemy.RuntimeContext | Scope.Scope>,
): Layer.Layer<Database> =>
  Layer.succeed(Database, {
    provider: "postgres",
    runtime: Effect.map(database, (db) =>
      drizzleAdapter(db, { provider: "pg", schema: { user, session, account, verification }, transaction: true }),
    ),
  });
