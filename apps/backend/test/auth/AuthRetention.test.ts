import * as Alchemy from "alchemy";
import { betterAuth } from "better-auth";
import * as DrizzlePg from "drizzle-orm/node-postgres";
import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as String from "effect/String";
import { Pool } from "pg";

import { Database } from "@alchemy.run/better-auth";
import { Drizzle } from "@alchemy.run/better-auth/Drizzle";
import { assert, describe, it } from "@effect/vitest";

import { makeRedactingAuthLogger } from "@pourover/auth/AuthLogger";
import { makeAuthOptions } from "@pourover/auth/AuthOptions";
import { account, relations, session, user, verification } from "@pourover/db/schema";

import { runAuthRetention } from "../../src/auth/AuthRetention.ts";
import { withLogLines } from "../support/withLogLines.ts";

const unreachableAuth = Effect.gen(function* () {
  const pool = yield* Effect.acquireRelease(
    Effect.sync(
      () =>
        new Pool({
          connectionString: "postgres://retention-secret@127.0.0.1:1/postgres",
          connectionTimeoutMillis: 2_000,
        }),
    ),
    (opened) => Effect.promise(() => opened.end()),
  );

  const db = DrizzlePg.drizzle({ client: pool, relations });
  const built = yield* Layer.build(Drizzle(db, { provider: "pg", schema: { user, session, account, verification } }));
  const adapter = yield* Context.get(built, Database).runtime;
  const logger = yield* makeRedactingAuthLogger;

  return betterAuth({
    ...makeAuthOptions({
      mail: {
        sendMagicLink: () => Promise.resolve(),
        sendVerificationEmail: () => Promise.resolve(),
        sendPasswordReset: () => Promise.resolve(),
      },
      logger,
    }),
    database: adapter,
    secret: "synthetic-secret-for-an-unreachable-database",
    baseURL: "http://localhost:8787",
  });
});

describe("runAuthRetention", () => {
  it.effect(
    "logs a failed sweep at ERROR with its stage and a redacted cause, and succeeds so the cron moves on",
    () =>
      Effect.gen(function* () {
        const instance = yield* unreachableAuth;

        const { lines } = yield* withLogLines(
          runAuthRetention(
            Effect.succeed(instance),
            { expiredRowGrace: Option.some(Duration.zero), unverifiedSignUp: Option.some(Duration.days(7)) },
            DateTime.makeUnsafe("2026-11-08T12:00:00Z"),
          ),
        );

        const retention = Array.filter(lines, (line) => String.includes("Auth retention")(line));

        assert.deepStrictEqual(
          Array.map(retention, (line) => Option.getOrNull(String.match(/level=\S+ message="[^"]+"|stage=\S+/g)(line))),
          [['level=ERROR message="Auth retention failed"', "stage=session"]],
        );
        assert.notInclude(Array.join(lines, "\n"), "retention-secret");
      }).pipe(Effect.scoped, Effect.provide([Alchemy.RuntimeContext.phantom])),
    30_000,
  );

  it.effect("logs a defect at ERROR with stage=defect and a redacted cause, and succeeds so the cron moves on", () =>
    Effect.gen(function* () {
      const { lines } = yield* withLogLines(
        runAuthRetention(
          Effect.die(new Error("synthetic pool failure for retention-secret")),
          { expiredRowGrace: Option.some(Duration.zero), unverifiedSignUp: Option.none() },
          DateTime.makeUnsafe("2026-11-08T12:00:00Z"),
        ),
      );

      const retention = Array.filter(lines, (line) => String.includes("Auth retention")(line));

      assert.deepStrictEqual(
        Array.map(retention, (line) =>
          Option.getOrNull(String.match(/level=\S+ message="[^"]+"|error=\S+|stage=\S+/g)(line)),
        ),
        [['level=ERROR message="Auth retention failed"', "stage=defect", "error=Error"]],
      );
      assert.notInclude(Array.join(lines, "\n"), "retention-secret");
    }),
  );
});
