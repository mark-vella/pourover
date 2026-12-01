import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { instanceId, suffix } from "./support/catalogue.ts";
import type { Fixture, FixtureObject, FixtureRow } from "./support/fixture.ts";
import { spawnTeardown } from "./support/runCli.ts";

const worker = (name: string): FixtureObject => ({ type: "Cloudflare.Worker", name });

/** A Worker of `stack` on `stage`, as an object and the state row that accounts for it. */
const workerOf = ({ stack, stage, id }: { readonly stack: string; readonly stage: string; readonly id: string }) => {
  const name = `${String.toLowerCase(stack)}-${String.toLowerCase(id)}-${stage}-${suffix}`;
  const row: FixtureRow = { stack, stage, fqn: id, type: "Cloudflare.Worker", instanceId, attr: { workerName: name } };

  return { object: worker(name), row };
};

const testAuth = workerOf({ stack: "PvAuthTest", stage: "dev", id: "Auth" });

const testOnboarding = workerOf({ stack: "PvAuthTest", stage: "dev", id: "Onboarding" });

const devAuth = workerOf({ stack: "Pourover", stage: "dev", id: "Auth" });

const testRecords = `PvAuthTest-MailRecords-dev-${suffix}`;

/** `dev`: Pourover's own Worker, and a test stack's two Workers, its KV namespace and a secret only state holds. */
const devSecret: FixtureRow = {
  stack: "PvAuthTest",
  stage: "dev",
  fqn: "BetterAuthSecret",
  type: "Alchemy.Random",
  instanceId,
};

const devStage: Fixture = {
  objects: [
    devAuth.object,
    testAuth.object,
    testOnboarding.object,
    { type: "Cloudflare.KV.Namespace", name: testRecords, key: "kv-records" },
  ],
  rows: [
    devAuth.row,
    testAuth.row,
    testOnboarding.row,
    {
      stack: "PvAuthTest",
      stage: "dev",
      fqn: "MailRecords",
      type: "Cloudflare.KV.Namespace",
      instanceId,
      attr: { title: testRecords, namespaceId: "kv-records" },
    },
    devSecret,
  ],
  failures: [],
};

const database = `pourover-database-prod-${suffix}`;

const prodAuth = workerOf({ stack: "Pourover", stage: "prod", id: "Auth" });

const prodOnboarding = workerOf({ stack: "Pourover", stage: "prod", id: "Onboarding" });

const aggregate = `${prodOnboarding.object.name}_Onboarding.ClientOnboardingAggregate`;

const demos = `pourovergithub-demos-live-mark-${suffix}`;

/**
 * `prod` as a deploy of this branch leaves it: the database and the Onboarding Worker stored with the protect policy,
 * PlanetScale's own protection on, the Onboarding Worker's Durable Object namespace, and a secret only state holds.
 * Beside it stands the pull request media bucket on `live_mark`, which needs no part of `prod`.
 */
const prodStage: Fixture = {
  objects: [
    prodAuth.object,
    prodOnboarding.object,
    { type: "Cloudflare.DurableObjectNamespace", name: aggregate, host: prodOnboarding.object.name },
    { type: "Planetscale.PostgresDatabase", name: database },
    { type: "Cloudflare.R2.Bucket", name: demos },
  ],
  rows: [
    prodAuth.row,
    { ...prodOnboarding.row, removalPolicy: "protect" },
    {
      stack: "Pourover",
      stage: "prod",
      fqn: "Database",
      type: "Planetscale.PostgresDatabase",
      instanceId,
      attr: { name: database, organization: "acme" },
      removalPolicy: "protect",
      // As a deploy stores it: the Workers reach the database through its Hyperdrive, so they go first.
      downstream: ["Auth", "Onboarding"],
    },
    { stack: "Pourover", stage: "prod", fqn: "AccountWriteKey", type: "Alchemy.Random", instanceId },
    {
      stack: "PouroverGithub",
      stage: "live_mark",
      fqn: "Demos",
      type: "Cloudflare.R2.Bucket",
      instanceId,
      attr: { bucketName: demos },
    },
  ],
  failures: [],
  deletionProtected: [database],
};

const forGood = [
  "teardown prod deletes stage prod of Pourover. Nothing below can be brought back:",
  `  goes for good  Durable Object namespace ${aggregate}, with all of its stored data`,
  `  goes for good  Worker ${prodAuth.object.name}`,
  `  goes for good  Worker ${prodOnboarding.object.name}`,
  `  goes for good  database ${database}, with every branch, table and row in it`,
  "  goes for good  secret AccountWriteKey, kept only in Alchemy's state; a deploy mints a new one",
  "It leaves:",
  "  stays  the account's shared Alchemy state store",
  `  stays  live-mark  Cloudflare.R2.Bucket  ${demos}  (PouroverGithub)`,
  `To delete it, --confirm-delete must be the database's name: ${database}`,
];

const lines = (...each: ReadonlyArray<string>) => Array.join([...each, ""], "\n");

// Each case starts a Node process that runs Alchemy's plan and apply, as `Cli.test.ts`'s do.
describe("teardown stage", { timeout: 30_000 }, () => {
  it.layer(NodeServices.layer)((cli) => {
    cli.effect("destroys every stack of the stage through Alchemy and ends with an empty census", () =>
      Effect.gen(function* () {
        const run = yield* spawnTeardown(devStage, ["stage", "--stage", "dev", "--confirm", "dev", "--yes"]);

        expect(run.stdout).toBe(
          lines(
            "teardown stage dev destroys these stacks, in this order: Pourover, PvAuthTest",
            "destroyed  dev  Pourover",
            "destroyed  dev  PvAuthTest",
            "census of stage dev: 0 standing, 0 left over",
          ),
        );
        expect(run.stderr).toContain("Plan: 4 to delete");
        expect(run.exitCode).toBe(0);
        expect(run.after.objects).toStrictEqual([]);
        expect(run.after.rows).toStrictEqual([]);
      }),
    );

    cli.effect("names an object the destroy cannot reach, because no state row names it, and exits 1", () =>
      Effect.gen(function* () {
        const orphan: FixtureObject = {
          type: "Cloudflare.Hyperdrive",
          name: `pvauthtest-authhyperdrive-dev-${suffix}`,
        };

        const run = yield* spawnTeardown({ ...devStage, objects: [...devStage.objects, orphan] }, [
          "stage",
          "--stage",
          "dev",
          "--confirm",
          "dev",
          "--yes",
        ]);

        expect(run.stdout).toBe(
          lines(
            "teardown stage dev destroys these stacks, in this order: Pourover, PvAuthTest",
            "destroyed  dev  Pourover",
            "destroyed  dev  PvAuthTest",
            "census of stage dev: 0 standing, 1 left over",
            `left over  dev  Cloudflare.Hyperdrive  ${orphan.name}  (PvAuthTest AuthHyperdrive: stage must hold nothing)`,
          ),
        );
        expect(run.stderr).toContain("teardown stage dev: 1 left over.\n");
        expect(run.stderr).toContain(
          "  1 of them no state row of ours names, so the same command cannot delete them: a destroy that finishes drops every row of its stage, one a deploy beside it wrote included. Remove each by hand; no teardown command deletes an object without a row yet.",
        );
        expect(run.stderr).not.toContain("run the same command again");
        expect(run.exitCode).toBe(1);
        expect(run.after.objects).toStrictEqual([orphan]);
      }),
    );

    cli.effect.each([
      {
        args: ["--stage", "prod", "--confirm", "prod"],
        says: "teardown stage refuses prod: it deletes the production database for good. Use `pnpm teardown prod`.",
      },
      {
        args: ["--stage", "dev", "--confirm", "dve"],
        says: 'teardown stage refused: --confirm "dve" is not --stage "dev". Type the stage twice. Nothing was deleted.',
      },
      {
        args: ["--stage", "staging", "--confirm", "staging"],
        says: 'teardown stage: no stack deploys on stage "staging". Stages: dev, live_mark, prod, or a run stage, t and five base36 characters.',
      },
    ])("refuses $args and deletes nothing", ({ args, says }) =>
      Effect.gen(function* () {
        const account = {
          ...prodStage,
          objects: [...prodStage.objects, ...devStage.objects],
          rows: [...prodStage.rows, ...devStage.rows],
        };

        const run = yield* spawnTeardown(account, ["stage", ...args, "--yes"]);

        expect(run.stderr).toContain(says);
        expect(run.stdout).toBe("");
        expect(run.exitCode).toBe(1);
        expect(run.after.objects).toStrictEqual(account.objects);
      }),
    );

    cli.effect("leaves Alchemy's approval to the person, and deletes nothing when no terminal can ask", () =>
      Effect.gen(function* () {
        const run = yield* spawnTeardown(devStage, ["stage", "--stage", "dev", "--confirm", "dev"]);

        expect(run.stdout).toContain(
          "not destroyed  dev  Pourover: Alchemy's plan needs your approval, and this terminal cannot ask. Run it in a terminal, or pass --yes to approve it. Nothing of it was deleted.",
        );
        expect(run.stdout).toContain(
          "not asked  dev  PvAuthTest: an earlier stack was declined. Nothing of it was deleted.",
        );
        expect(run.stdout).toContain("census of stage dev: 0 standing, 9 left over");
        expect(run.exitCode).toBe(1);
        expect(run.after.objects).toStrictEqual(devStage.objects);
      }),
    );

    cli.effect(
      "refuses before any delete when a state row names an object that is not that stack's on that stage",
      () =>
        Effect.gen(function* () {
          const adopted: FixtureRow = { ...testOnboarding.row, fqn: "Landing", attr: { workerName: "acme-api" } };

          const account = {
            ...devStage,
            objects: [...devStage.objects, worker("acme-api")],
            rows: [...devStage.rows, adopted],
          };

          const run = yield* spawnTeardown(account, ["stage", "--stage", "dev", "--confirm", "dev", "--yes"]);

          expect(run.stderr).toContain(
            "teardown stage refused: a destroy of PvAuthTest on dev would delete objects that are not this repository's on dev. Nothing was deleted.",
          );
          expect(run.stderr).toContain(
            "PvAuthTest/dev Landing: Cloudflare.Worker acme-api does not parse back to PvAuthTest on dev",
          );
          expect(run.exitCode).toBe(1);
          expect(run.after.objects).toStrictEqual(account.objects);
        }),
    );

    // The late row does not outlive the destroy on the in-memory store (Alchemy's apply deletes the stage's remaining
    // persisted state once a destroy converges, `alchemy/src/Plan.ts:2744-2752`), so the census finds its object alone.
    cli.effect("fails on what a deploy beside it wrote to the stage while it ran", () =>
      Effect.gen(function* () {
        const late = workerOf({ stack: "Pourover", stage: "dev", id: "Onboarding" });

        const run = yield* spawnTeardown(
          { ...devStage, objects: [...devStage.objects, late.object], arrivesDuring: late.row },
          ["stage", "--stage", "dev", "--confirm", "dev", "--yes"],
        );

        expect(run.stdout).toContain("destroyed  dev  Pourover");
        expect(run.stdout).toContain(
          lines(
            "census of stage dev: 0 standing, 1 left over",
            `left over  dev  Cloudflare.Worker  ${late.object.name}  (Pourover Onboarding: stage must hold nothing)`,
          ),
        );
        // The destroy dropped the row the deploy wrote with the rest of the stage, so a rerun would plan nothing for it.
        expect(run.stderr).toContain("teardown stage dev: 1 left over.\n");
        expect(run.stderr).toContain(
          "  1 of them no state row of ours names, so the same command cannot delete them: a destroy that finishes drops every row of its stage, one a deploy beside it wrote included. Remove each by hand; no teardown command deletes an object without a row yet.",
        );
        expect(run.exitCode).toBe(1);
      }),
    );

    cli.effect(
      "refuses before any plan a stage with a stack it has no provider for, and never says to clear rows",
      () =>
        Effect.gen(function* () {
          const variable: FixtureRow = {
            stack: "PouroverGithub",
            stage: "live_mark",
            fqn: "DemoBucketVariable",
            type: "GitHub.Variable",
            instanceId,
          };

          const account = { ...prodStage, rows: [...prodStage.rows, variable] };

          const run = yield* spawnTeardown(account, [
            "stage",
            "--stage",
            "live_mark",
            "--confirm",
            "live_mark",
            "--yes",
          ]);

          expect(run.stderr).toContain(
            "teardown stage refused: this command does not tear down PouroverGithub on live_mark: it has no provider for every type its rows hold. Nothing was deleted.",
          );
          expect(run.stderr).toContain("  PouroverGithub on live_mark holds GitHub.Variable");
          expect(run.stderr).not.toContain("clear the state row");
          expect(run.stderr).not.toContain("Plan:");
          expect(run.stdout).toBe("");
          expect(run.exitCode).toBe(1);
          expect(run.after.objects).toStrictEqual(account.objects);
        }),
    );

    cli.effect("refuses a row whose id names another project's object, though its own name is ours", () =>
      Effect.gen(function* () {
        const theirs: FixtureObject = { type: "Cloudflare.KV.Namespace", name: "acme-sessions", key: "kv-acme" };

        const account = {
          ...devStage,
          objects: [...devStage.objects, theirs],
          rows: Array.map(devStage.rows, (row) =>
            row.fqn === "MailRecords" ? { ...row, attr: { title: testRecords, namespaceId: "kv-acme" } } : row,
          ),
        };

        const run = yield* spawnTeardown(account, ["stage", "--stage", "dev", "--confirm", "dev", "--yes"]);

        expect(run.stderr).toContain(
          "PvAuthTest/dev MailRecords: Cloudflare.KV.Namespace kv-acme is acme-sessions in the account, which does not parse back to PvAuthTest on dev",
        );
        expect(run.exitCode).toBe(1);
        expect(run.after.objects).toStrictEqual(account.objects);
      }),
    );

    cli.effect("names what a failed delete left, and a second run of the same command finishes it", () =>
      Effect.gen(function* () {
        const first = yield* spawnTeardown({ ...devStage, failingDeletes: [testOnboarding.object.name] }, [
          "stage",
          "--stage",
          "dev",
          "--confirm",
          "dev",
          "--yes",
        ]);

        expect(first.stdout).toContain("destroyed  dev  Pourover");
        expect(first.stdout).toContain(`destroy failed  dev  PvAuthTest: `);
        expect(first.stdout).toContain(`${testOnboarding.object.name} did not answer`);
        expect(first.stdout).toContain(
          lines(
            "census of stage dev: 0 standing, 2 left over",
            `left over  dev  Cloudflare.Worker  ${testOnboarding.object.name}  (PvAuthTest Onboarding: stage must hold nothing)`,
            "left over  dev  state row  PvAuthTest Onboarding  (stage must hold nothing)",
          ),
        );
        expect(first.stderr).toContain("teardown stage dev: 1 destroy did not finish, 2 left over.");
        expect(first.exitCode).toBe(1);
        expect(Array.map(first.after.rows, ({ fqn, status }) => ({ fqn, status }))).toStrictEqual([
          { fqn: "Onboarding", status: "deleting" },
        ]);

        const second = yield* spawnTeardown({ ...first.after, failingDeletes: [] }, [
          "stage",
          "--stage",
          "dev",
          "--confirm",
          "dev",
          "--yes",
        ]);

        expect(second.stdout).toBe(
          lines(
            "teardown stage dev destroys these stacks, in this order: PvAuthTest",
            "destroyed  dev  PvAuthTest",
            "census of stage dev: 0 standing, 0 left over",
          ),
        );
        expect(second.exitCode).toBe(0);
        expect(second.after.objects).toStrictEqual([]);
      }),
    );
  });
});

describe("teardown prod", { timeout: 30_000 }, () => {
  it.layer(NodeServices.layer)((cli) => {
    cli.effect("refuses while dev or a test stack stands, naming each, and deletes nothing", () =>
      Effect.gen(function* () {
        const account = {
          ...prodStage,
          objects: [...prodStage.objects, devAuth.object],
          rows: [...prodStage.rows, devAuth.row, devSecret],
        };

        const run = yield* spawnTeardown(account, ["prod", "--confirm-delete", database, "--yes"]);

        expect(run.stderr).toContain(
          "teardown prod refused: these still stand, and each needs prod's database or cannot be told apart from what does. Tear them down first, with `pnpm teardown stage`. Nothing was deleted.",
        );
        expect(run.stderr).toContain("  stands  dev  state row  Pourover Auth");
        expect(run.stderr).toContain("  stands  dev  state row  PvAuthTest BetterAuthSecret");
        expect(run.stderr).toContain(`  stands  dev  Cloudflare.Worker  ${devAuth.object.name}  (Pourover)`);
        expect(run.stdout).toBe("");
        expect(run.exitCode).toBe(1);
        expect(run.after.objects).toStrictEqual(account.objects);
        expect(run.lifted).toBe("");
      }),
    );

    cli.effect("prints what goes for good, and refuses a name that is not the database's", () =>
      Effect.gen(function* () {
        const run = yield* spawnTeardown(prodStage, ["prod", "--confirm-delete", "pourover-database", "--yes"]);

        expect(run.stdout).toBe(lines(...forGood));
        expect(run.stderr).toContain(
          `teardown prod refused: --confirm-delete "pourover-database" is not "${database}". Type it exactly. Nothing was deleted.`,
        );
        expect(run.exitCode).toBe(1);
        expect(run.after.objects).toStrictEqual(prodStage.objects);
        expect(run.lifted).toBe("");
      }),
    );

    cli.effect("with the database's name, lifts the protection, destroys prod and ends with an empty census", () =>
      Effect.gen(function* () {
        const run = yield* spawnTeardown(prodStage, ["prod", "--confirm-delete", database, "--yes"]);

        expect(run.stdout).toBe(
          lines(
            ...forGood,
            "destroyed  prod  Pourover",
            `PlanetScale deletion protection of ${database}: the database is deleted`,
            "census of stage prod: 0 standing, 0 left over",
          ),
        );
        expect(run.stderr).toContain("Plan: 4 to delete");
        expect(run.exitCode).toBe(0);
        expect(run.lifted).toBe(`${database}\n`);
        expect(run.after.objects).toStrictEqual([{ type: "Cloudflare.R2.Bucket", name: demos }]);
        expect(Array.map(run.after.rows, ({ stack, fqn }) => `${stack} ${fqn}`)).toStrictEqual([
          "PouroverGithub Demos",
        ]);
      }),
    );

    cli.effect("refuses before any delete when a prod state row names another project's Worker, naming the row", () =>
      Effect.gen(function* () {
        const adopted: FixtureRow = { ...prodAuth.row, fqn: "Landing", attr: { workerName: "acme-api" } };

        const account = {
          ...prodStage,
          objects: [...prodStage.objects, worker("acme-api")],
          rows: [...prodStage.rows, adopted],
        };

        const run = yield* spawnTeardown(account, ["prod", "--confirm-delete", database, "--yes"]);

        expect(run.stderr).toContain(
          "teardown prod refused: a destroy of Pourover on prod would delete objects that are not this repository's on prod. Nothing was deleted.",
        );
        expect(run.stderr).toContain(
          "Pourover/prod Landing: Cloudflare.Worker acme-api does not parse back to Pourover on prod",
        );
        expect(run.exitCode).toBe(1);
        expect(run.after.objects).toStrictEqual(account.objects);
        expect(run.lifted).toBe("");
      }),
    );

    cli.effect.each([
      { liftFails: "fails" as const, says: "PlanetScale answered 503" },
      { liftFails: "dies" as const, says: "the settings call crashed" },
    ])("deletes nothing when the lift $liftFails, and turns the protection back on", ({ liftFails, says }) =>
      Effect.gen(function* () {
        const run = yield* spawnTeardown({ ...prodStage, liftFails }, ["prod", "--confirm-delete", database, "--yes"]);

        expect(run.stdout).toContain(
          `destroy failed  prod  Pourover: PlanetScale did not lift the deletion protection of ${database}, so nothing of Pourover was deleted: `,
        );
        expect(run.stdout).toContain(says);
        expect(run.stdout).toContain(
          lines(`PlanetScale deletion protection of ${database}: on`, "census of stage prod: 0 standing, 8 left over"),
        );
        // The census reads the flag back from PlanetScale's list, after the guard.
        expect(run.stdout).toMatch(new RegExp(`deletion protection  prod  ${database}  on\n$`, "u"));
        expect(run.exitCode).toBe(1);
        expect(run.after.objects).toStrictEqual(prodStage.objects);
        expect(run.after.deletionProtected).toStrictEqual([database]);
        expect(run.after.rows).toStrictEqual(
          Array.map(prodStage.rows, (row) => ({
            ...row,
            attr: row.attr ?? {},
            removalPolicy: row.removalPolicy ?? "destroy",
            downstream: row.downstream ?? [],
            status: "created",
          })),
        );
      }),
    );

    cli.effect("asks for the stage's name once the database's row is gone, as after a teardown that deleted it", () =>
      Effect.gen(function* () {
        const account = {
          ...prodStage,
          objects: Array.filter(prodStage.objects, ({ name }) => name !== database),
          rows: Array.filter(prodStage.rows, ({ fqn }) => fqn !== "Database"),
        };

        const named = yield* spawnTeardown(account, ["prod", "--confirm-delete", database, "--yes"]);

        expect(named.stdout).toContain(
          "The database's state row is gone, so this destroy holds no database, and the stage's name is the whole confirmation: --confirm-delete prod",
        );
        expect(named.exitCode).toBe(1);
        expect(named.after.objects).toStrictEqual(account.objects);

        const staged = yield* spawnTeardown(account, ["prod", "--confirm-delete", "prod", "--yes"]);

        expect(staged.stdout).toContain(
          lines(
            "destroyed  prod  Pourover",
            "PlanetScale deletion protection: this destroy held no database, so it lifted none",
            "census of stage prod: 0 standing, 0 left over",
          ),
        );
        expect(staged.exitCode).toBe(0);
        expect(staged.lifted).toBe("");
      }),
    );

    cli.effect(
      "turns the protection back on when a delete before the database's fails, and a second run finishes it",
      () =>
        Effect.gen(function* () {
          const first = yield* spawnTeardown({ ...prodStage, failingDeletes: [prodOnboarding.object.name] }, [
            "prod",
            "--confirm-delete",
            database,
            "--yes",
          ]);

          expect(first.stdout).toContain(`${prodOnboarding.object.name} did not answer`);
          expect(first.stdout).toContain("Database (Planetscale.PostgresDatabase): skipped");
          expect(first.stdout).toContain(
            lines(
              `PlanetScale deletion protection of ${database}: on`,
              "census of stage prod: 0 standing, 5 left over",
              `left over  prod  Cloudflare.DurableObjectNamespace  ${aggregate}  (Pourover Onboarding: stage must hold nothing)`,
              `left over  prod  Cloudflare.Worker  ${prodOnboarding.object.name}  (Pourover Onboarding: stage must hold nothing)`,
              `left over  prod  Planetscale.PostgresDatabase  ${database}  (Pourover Database: stage must hold nothing)`,
              "left over  prod  state row  Pourover Database  (stage must hold nothing)",
              "left over  prod  state row  Pourover Onboarding  (stage must hold nothing)",
              `deletion protection  prod  ${database}  on`,
            ),
          );
          expect(first.exitCode).toBe(1);
          // The database the destroy never reached keeps `protect` in the store, so a plain destroy is still refused, and
          // PlanetScale's own protection is on again. The Worker whose delete failed is stored with the policy the
          // lifted plan read.
          expect(
            Array.map(first.after.rows, ({ stack, fqn, status, removalPolicy }) => ({
              stack,
              fqn,
              status,
              removalPolicy,
            })),
          ).toStrictEqual([
            { stack: "Pourover", fqn: "Onboarding", status: "deleting", removalPolicy: "destroy" },
            { stack: "Pourover", fqn: "Database", status: "created", removalPolicy: "protect" },
            { stack: "PouroverGithub", fqn: "Demos", status: "created", removalPolicy: "destroy" },
          ]);
          expect(first.after.deletionProtected).toStrictEqual([database]);

          const second = yield* spawnTeardown({ ...first.after, failingDeletes: [] }, [
            "prod",
            "--confirm-delete",
            database,
            "--yes",
          ]);

          expect(second.stdout).toContain(
            lines(
              "destroyed  prod  Pourover",
              `PlanetScale deletion protection of ${database}: the database is deleted`,
              "census of stage prod: 0 standing, 0 left over",
            ),
          );
          expect(second.exitCode).toBe(0);
          expect(second.after.objects).toStrictEqual([{ type: "Cloudflare.R2.Bucket", name: demos }]);
        }),
    );

    cli.effect("turns the protection back on when the database's own delete fails", () =>
      Effect.gen(function* () {
        const run = yield* spawnTeardown({ ...prodStage, failingDeletes: [database] }, [
          "prod",
          "--confirm-delete",
          database,
          "--yes",
        ]);

        expect(run.stdout).toContain(`Planetscale.PostgresDatabase ${database} did not answer`);
        expect(run.stdout).toContain(`PlanetScale deletion protection of ${database}: on\ncensus of stage prod`);
        expect(run.stdout).toMatch(new RegExp(`deletion protection  prod  ${database}  on\n$`, "u"));
        expect(run.exitCode).toBe(1);
        expect(run.after.deletionProtected).toStrictEqual([database]);
        // The row whose delete failed is stored `deleting` with the lifted plan's policy, so a plain destroy plans its
        // delete; PlanetScale's protection, on again, is what refuses it.
        expect(
          Function.pipe(
            run.after.rows,
            Array.filter(({ fqn }) => fqn === "Database"),
            Array.map(({ status, removalPolicy }) => ({ status, removalPolicy })),
          ),
        ).toStrictEqual([{ status: "deleting", removalPolicy: "destroy" }]);
      }),
    );

    cli.effect("turns the protection back on when it is interrupted while Alchemy deletes, and says so last", () =>
      Effect.gen(function* () {
        const run = yield* spawnTeardown(
          { ...prodStage, hangingDeletes: [prodOnboarding.object.name] },
          ["prod", "--confirm-delete", database, "--yes"],
          {},
          { signals: [{ when: "[Onboarding] deleting", signal: "SIGINT" }] },
        );

        expect(run.lifted).toBe(`${database}\n`);
        expect(run.stdout).toMatch(new RegExp(`PlanetScale deletion protection of ${database}: on\n$`, "u"));
        expect(run.stdout).not.toContain("census of stage prod");
        expect(run.exitCode).not.toBe(0);
        expect(run.after.deletionProtected).toStrictEqual([database]);
        expect(run.after.objects).toContainEqual({ type: "Planetscale.PostgresDatabase", name: database });
      }),
    );

    cli.effect("turns the protection back on when its terminal hangs up while Alchemy deletes, and says so last", () =>
      Effect.gen(function* () {
        const run = yield* spawnTeardown(
          { ...prodStage, hangingDeletes: [prodOnboarding.object.name] },
          ["prod", "--confirm-delete", database, "--yes"],
          {},
          { signals: [{ when: "[Onboarding] deleting", signal: "SIGHUP" }] },
        );

        expect(run.lifted).toBe(`${database}\n`);
        expect(run.stdout).toMatch(new RegExp(`PlanetScale deletion protection of ${database}: on\n$`, "u"));
        expect(run.stdout).not.toContain("census of stage prod");
        expect(run.exitCode).not.toBe(0);
        // The run wrote the account back, so its own finalizers ran.
        expect(run.after.deletionProtected).toStrictEqual([database]);
      }),
    );

    cli.effect("holds a second hang-up while it turns the protection back on, and finishes it", () =>
      Effect.gen(function* () {
        const run = yield* spawnTeardown(
          { ...prodStage, hangingDeletes: [prodOnboarding.object.name], protectDelayMillis: 1500 },
          ["prod", "--confirm-delete", database, "--yes"],
          {},
          {
            signals: [
              { when: "[Onboarding] deleting", signal: "SIGHUP" },
              { when: "PlanetScale settings call begun", signal: "SIGHUP" },
            ],
          },
        );

        expect(run.stderr).toContain("PlanetScale settings call begun");
        expect(run.stdout).toMatch(new RegExp(`PlanetScale deletion protection of ${database}: on\n$`, "u"));
        expect(run.exitCode).not.toBe(0);
        expect(run.after.deletionProtected).toStrictEqual([database]);
      }),
    );

    // The interrupt the mask held replaces the command's own failure when the mask ends, so the line printed inside it
    // is the only one these endings are sure to show.
    cli.effect.each([
      {
        name: "a Ctrl-C, when the restore fails",
        signal: "SIGINT",
        restore: { protectFails: true },
        message: "PlanetScale answered 503",
      },
      {
        name: "a Ctrl-C, when the restore never answers",
        signal: "SIGINT",
        restore: { protectHangs: true },
        message: "PlanetScale did not answer within 1s",
      },
      {
        name: "a hang-up, when the restore never answers",
        signal: "SIGHUP",
        restore: { protectHangs: true },
        message: "PlanetScale did not answer within 1s",
      },
    ] as const)("names the repair after $name", ({ signal, restore, message }) =>
      Effect.gen(function* () {
        const run = yield* spawnTeardown(
          {
            ...prodStage,
            ...restore,
            hangingDeletes: [prodOnboarding.object.name],
            protectionDeadlineMillis: 1000,
          },
          ["prod", "--confirm-delete", database, "--yes"],
          {},
          { signals: [{ when: "[Onboarding] deleting", signal }] },
        );

        expect(run.lifted).toBe(`${database}\n`);
        expect(run.stderr).toContain(
          `PlanetScale deletion protection of ${database}: not confirmed, it may be off: ${message}. It is off if this run lifted it, and a deploy does not turn it on. Turn it on with: pnpm teardown protect --database ${database} --organization acme\n`,
        );
        expect(run.stdout).not.toContain("census of stage prod");
        expect(run.exitCode).toBe(130);
        expect(run.after.deletionProtected).toStrictEqual([]);
      }),
    );

    cli.effect(
      "stops waiting for a restore that never answers, says the flag is not confirmed, and names the repair",
      () =>
        Effect.gen(function* () {
          const run = yield* spawnTeardown(
            { ...prodStage, failingDeletes: [database], protectHangs: true, protectionDeadlineMillis: 1000 },
            ["prod", "--confirm-delete", database, "--yes"],
          );

          expect(run.stdout).not.toContain(`PlanetScale deletion protection of ${database}`);
          expect(run.stdout).toContain("census of stage prod");
          expect(run.stderr).toContain(
            `PlanetScale deletion protection of ${database}: not confirmed, it may be off: PlanetScale did not answer within 1s. It is off if this run lifted it, and a deploy does not turn it on. Turn it on with: pnpm teardown protect --database ${database} --organization acme\n`,
          );
          expect(run.stderr).toMatch(
            new RegExp(
              `teardown prod could not turn PlanetScale's deletion protection of ${database} back on. Turn it on with: pnpm teardown protect --database ${database} --organization acme\n$`,
              "u",
            ),
          );
          expect(run.exitCode).toBe(1);
        }),
    );

    cli.effect(
      "says on, and that the delete was already accepted, when PlanetScale still answers for a deleted database",
      () =>
        Effect.gen(function* () {
          const run = yield* spawnTeardown({ ...prodStage, settingsAfterDelete: "on" }, [
            "prod",
            "--confirm-delete",
            database,
            "--yes",
          ]);

          expect(run.stdout).toContain(
            lines(
              "destroyed  prod  Pourover",
              `PlanetScale deletion protection of ${database}: on, though PlanetScale had already accepted the database's delete, which the flag does not take back; the census below says whether it still stands. If it does, its delete may still be running: run \`pnpm teardown census\` again later, and only if it still lists the database, turn its protection off in PlanetScale and remove it by hand`,
              "census of stage prod: 0 standing, 0 left over",
            ),
          );
          expect(run.exitCode).toBe(0);
        }),
    );

    cli.effect("leaves a census that fails on the flag a killed teardown left off, naming the repair", () =>
      Effect.gen(function* () {
        // As a SIGKILL between the lift and the restore leaves prod: everything stands, PlanetScale's flag is off.
        const run = yield* spawnTeardown({ ...prodStage, deletionProtected: [] }, ["census"]);

        expect(run.stdout).toContain(
          `deletion protection  prod  ${database}  off: PlanetScale will delete it on request, and a deploy does not turn it on. Turn it on with: pnpm teardown protect --database ${database} --organization acme`,
        );
        expect(run.stderr).toContain("census: 1 with PlanetScale's deletion protection off");
        expect(run.exitCode).toBe(1);

        // The flag is read for the stage the census is asked about: prod's, not dev's.
        const ofProd = yield* spawnTeardown({ ...prodStage, deletionProtected: [] }, ["census", "--stage", "prod"]);

        expect(ofProd.stdout).toContain(`deletion protection  prod  ${database}  off`);
        expect(ofProd.exitCode).toBe(1);

        const ofDev = yield* spawnTeardown({ ...prodStage, deletionProtected: [] }, ["census", "--stage", "dev"]);

        expect(ofDev.stdout).not.toContain("deletion protection");
        expect(ofDev.exitCode).toBe(0);

        const guarded = yield* spawnTeardown(prodStage, ["census"]);

        expect(guarded.stdout).toContain(`deletion protection  prod  ${database}  on`);
        expect(guarded.exitCode).toBe(0);
      }),
    );

    cli.effect("refuses to call a database PlanetScale does not have repaired", () =>
      Effect.gen(function* () {
        const run = yield* spawnTeardown(prodStage, [
          "protect",
          "--database",
          "pourover-databse",
          "--organization",
          "acme",
        ]);

        expect(run.stderr).toContain(
          "teardown protect: PlanetScale has no database pourover-databse in acme, so nothing was turned on.",
        );
        expect(run.stdout).toBe("");
        expect(run.exitCode).toBe(1);
        expect(run.after.deletionProtected).toStrictEqual([database]);
      }),
    );

    cli.effect("exits non-zero, naming the command that repairs it, when the protection cannot be turned back on", () =>
      Effect.gen(function* () {
        const run = yield* spawnTeardown({ ...prodStage, failingDeletes: [database], protectFails: true }, [
          "prod",
          "--confirm-delete",
          database,
          "--yes",
        ]);

        expect(run.stdout).not.toContain(`PlanetScale deletion protection of ${database}`);
        expect(run.stderr).toContain(
          `PlanetScale deletion protection of ${database}: not confirmed, it may be off: PlanetScale answered 503. It is off if this run lifted it, and a deploy does not turn it on. Turn it on with: pnpm teardown protect --database ${database} --organization acme\n`,
        );
        // The census then reads the flag off from PlanetScale's list, and names the same repair.
        expect(run.stdout).toMatch(
          new RegExp(
            `deletion protection  prod  ${database}  off: PlanetScale will delete it on request, and a deploy does not turn it on. Turn it on with: pnpm teardown protect --database ${database} --organization acme\n$`,
            "u",
          ),
        );
        expect(run.stderr).toContain(
          "teardown prod: 1 destroy did not finish, 2 left over, 1 with PlanetScale's deletion protection off.",
        );
        expect(run.stderr).toMatch(
          new RegExp(
            `teardown prod could not turn PlanetScale's deletion protection of ${database} back on. Turn it on with: pnpm teardown protect --database ${database} --organization acme\n$`,
            "u",
          ),
        );
        expect(run.exitCode).toBe(1);
        expect(run.after.deletionProtected).toStrictEqual([]);

        const repaired = yield* spawnTeardown({ ...run.after, protectFails: false }, [
          "protect",
          "--database",
          database,
          "--organization",
          "acme",
        ]);

        expect(repaired.stdout).toBe(lines(`PlanetScale deletion protection of ${database}: on`));
        expect(repaired.exitCode).toBe(0);
        expect(repaired.after.deletionProtected).toStrictEqual([database]);
        expect(repaired.lifted).toBe("");
      }),
    );

    cli.effect("turns the protection back on after refusing a destroy that would delete another project's Worker", () =>
      Effect.gen(function* () {
        const adopted: FixtureRow = { ...prodAuth.row, fqn: "Landing", attr: { workerName: "acme-api" } };

        const account = {
          ...prodStage,
          deletionProtected: [],
          objects: [...prodStage.objects, worker("acme-api")],
          rows: [...prodStage.rows, adopted],
        };

        const run = yield* spawnTeardown(account, ["prod", "--confirm-delete", database, "--yes"]);

        expect(run.stdout).toMatch(new RegExp(`PlanetScale deletion protection of ${database}: on\n$`, "u"));
        expect(run.exitCode).toBe(1);
        expect(run.after.deletionProtected).toStrictEqual([database]);
      }),
    );
  });
});
