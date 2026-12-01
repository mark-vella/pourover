import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { instanceId, suffix } from "./support/catalogue.ts";
import type { Fixture } from "./support/fixture.ts";
import { spawnTeardown } from "./support/runCli.ts";

/** The census's own view of a run: what it printed, its exit code, and whether the stand-in store's deploy ran. */
const runCli = Effect.fnUntraced(function* (
  fixture: Fixture,
  args: ReadonlyArray<string>,
  env: Readonly<Record<string, string | undefined>> = {},
) {
  const { stdout, stderr, exitCode, deployed } = yield* spawnTeardown(fixture, args, env);

  return { stdout, stderr, exitCode, deployed };
});

const empty: Fixture = { objects: [], rows: [], failures: [] };

const worker = (name: string) => ({ type: "Cloudflare.Worker" as const, name });

const sending = (name: string, zone: string) => ({ type: "Cloudflare.Email.SendingSubdomain" as const, name, zone });

const onboardingScript = `pvauthtest-onboarding-t0a1b2-${suffix}`;

/** One leftover of each kind, beside a standing Worker with its state row and another project's Worker. */
const leftOfEachKind: Fixture = {
  objects: [
    worker(`pourover-auth-prod-${suffix}`),
    worker("acme-api"),
    worker(`pvauthtest-auth-t0a1b2-${suffix}`),
    { type: "Cloudflare.Hyperdrive", name: `pvauthtest-authhyperdrive-t0a1b2-${suffix}` },
    { type: "Cloudflare.KV.Namespace", name: `PvAuthTest-MailRecords-t0a1b2-${suffix}` },
    { type: "Planetscale.PostgresBranch", name: `pvauthtest-databasebranch-t0a1b2-${suffix}` },
    { type: "Planetscale.PostgresRole", name: `pvauthtest-authruntimerestricted-t0a1b2-${suffix}` },
    { type: "Planetscale.PostgresDatabase", name: `pourover-database-t0a1b2-${suffix}` },
    { type: "Cloudflare.Access.Application", name: `Pourover-BackofficeAccess-t0a1b2-${suffix}` },
    { type: "Cloudflare.R2.Bucket", name: `pourovergithub-demos-old-${suffix}` },
    {
      type: "Cloudflare.Workflow",
      name: `${onboardingScript}-onboarding-domainbackfill-1a2b3c4d`,
      host: onboardingScript,
    },
    {
      type: "Cloudflare.DurableObjectNamespace",
      name: `${onboardingScript}_Onboarding.ClientOnboardingAggregate`,
      host: onboardingScript,
    },
    worker(`pourover-onboarding-dev-${suffix}`),
    worker("pouroverclientmaintenancedrillctpih72jv6ow5a6vxqqu3fwk"),
  ],
  rows: [
    { stack: "Pourover", stage: "prod", fqn: "Auth", type: "Cloudflare.Worker", instanceId },
    { stack: "PvAuthTest", stage: "dev", fqn: "Auth", type: "Cloudflare.Worker", instanceId },
  ],
  failures: [],
};

// Each case starts a Node process, which took up to 4.6 seconds under `pnpm check`'s load, near vitest's 5-second default.
describe("teardown census", { timeout: 30_000 }, () => {
  it.layer(NodeServices.layer)((cli) => {
    cli.effect("exits 0 over an empty account", () =>
      Effect.gen(function* () {
        const run = yield* runCli(empty, ["census"]);

        expect(run).toStrictEqual({
          stdout: "census: 0 standing, 0 left over\n",
          stderr: "",
          exitCode: 0,
          deployed: false,
        });
      }),
    );

    cli.effect("names each leftover with its stage, keeps the standing Worker and another project's, and exits 1", () =>
      Effect.gen(function* () {
        const run = yield* runCli(leftOfEachKind, ["census"]);

        expect(run.stdout).toBe(
          Array.join(
            [
              "census: 1 standing, 13 left over",
              `standing  prod  Cloudflare.Worker  pourover-auth-prod-${suffix}  (Pourover)`,
              `left over  dev  Cloudflare.Worker  pourover-onboarding-dev-${suffix}  (Pourover Onboarding: no state row)`,
              "left over  dev  state row  PvAuthTest Auth  (stage must not stand)",
              `left over  old  Cloudflare.R2.Bucket  pourovergithub-demos-old-${suffix}  (PouroverGithub Demos: stage must not stand)`,
              `left over  t0a1b2  Cloudflare.Access.Application  Pourover-BackofficeAccess-t0a1b2-${suffix}  (Pourover BackofficeAccess: stage must not stand)`,
              `left over  t0a1b2  Cloudflare.DurableObjectNamespace  ${onboardingScript}_Onboarding.ClientOnboardingAggregate  (PvAuthTest Onboarding: stage must not stand)`,
              `left over  t0a1b2  Cloudflare.Hyperdrive  pvauthtest-authhyperdrive-t0a1b2-${suffix}  (PvAuthTest AuthHyperdrive: stage must not stand)`,
              `left over  t0a1b2  Cloudflare.KV.Namespace  PvAuthTest-MailRecords-t0a1b2-${suffix}  (PvAuthTest MailRecords: stage must not stand)`,
              `left over  t0a1b2  Cloudflare.Worker  pvauthtest-auth-t0a1b2-${suffix}  (PvAuthTest Auth: stage must not stand)`,
              `left over  t0a1b2  Cloudflare.Workflow  ${onboardingScript}-onboarding-domainbackfill-1a2b3c4d  (PvAuthTest Onboarding: stage must not stand)`,
              `left over  t0a1b2  Planetscale.PostgresBranch  pvauthtest-databasebranch-t0a1b2-${suffix}  (PvAuthTest DatabaseBranch: stage must not stand)`,
              `left over  t0a1b2  Planetscale.PostgresDatabase  pourover-database-t0a1b2-${suffix}  (Pourover Database: stage must not stand)`,
              `left over  t0a1b2  Planetscale.PostgresRole  pvauthtest-authruntimerestricted-t0a1b2-${suffix}  (PvAuthTest AuthRuntimeRestricted: stage must not stand)`,
              "unattributed  Cloudflare.Worker  pouroverclientmaintenancedrillctpih72jv6ow5a6vxqqu3fwk  (looks like ours, does not parse back)",
              "",
            ],
            "\n",
          ),
        );
        expect(run.stderr).toContain("census: 13 left over");
        expect(run.exitCode).toBe(1);
      }),
    );

    cli.effect("with --stage, holds the standing stage to empty too", () =>
      Effect.gen(function* () {
        const run = yield* runCli(leftOfEachKind, ["census", "--stage", "prod"]);

        expect(run.stdout).toBe(
          Array.join(
            [
              "census of stage prod: 0 standing, 3 left over",
              `left over  prod  Cloudflare.Worker  pourover-auth-prod-${suffix}  (Pourover Auth: stage must hold nothing)`,
              "left over  prod  state row  Pourover Auth  (stage must hold nothing)",
              "unattributed  Cloudflare.Worker  pouroverclientmaintenancedrillctpih72jv6ow5a6vxqqu3fwk  (looks like ours, does not parse back)",
              "",
            ],
            "\n",
          ),
        );
        expect(run.exitCode).toBe(1);
      }),
    );

    cli.effect("fails as incomplete when a list call fails, whatever the account holds", () =>
      Effect.gen(function* () {
        const run = yield* runCli(
          { ...empty, failures: [{ source: "Planetscale.PostgresBranch", message: "403 Forbidden" }] },
          ["census"],
        );

        expect(run.stdout).toBe("");
        expect(run.stderr).toContain(
          "census incomplete: the census could not look at everything, so an empty answer proves nothing",
        );
        expect(run.stderr).toContain("Planetscale.PostgresBranch: 403 Forbidden");
        expect(run.exitCode).toBe(1);
      }),
    );

    cli.effect("reports a stack the catalogue lacks, its objects and its rows, and names another project's", () =>
      Effect.gen(function* () {
        const run = yield* runCli(
          {
            ...empty,
            objects: [
              worker(`pvnewsuite-auth-t0a1b2-${suffix}`),
              { type: "Cloudflare.KV.Namespace", name: `PvNewSuite-MailRecords-t0a1b2-${suffix}` },
            ],
            rows: [
              { stack: "PvNewSuite", stage: "t0a1b2", fqn: "Auth", type: "Cloudflare.Worker", instanceId },
              { stack: "PouroverAuthTest", stage: "dev", fqn: "Auth", type: "Cloudflare.Worker", instanceId },
              { stack: "Acme", stage: "prod", fqn: "Api", type: "Cloudflare.Worker", instanceId },
            ],
          },
          ["census"],
        );

        expect(run.stdout).toBe(
          Array.join(
            [
              "census: 0 standing, 4 left over",
              "left over  dev  state row  PouroverAuthTest Auth  (stack not in the catalogue)",
              "left over  t0a1b2  state row  PvNewSuite Auth  (stack not in the catalogue)",
              `unattributed  Cloudflare.KV.Namespace  PvNewSuite-MailRecords-t0a1b2-${suffix}  (looks like ours, does not parse back)`,
              `unattributed  Cloudflare.Worker  pvnewsuite-auth-t0a1b2-${suffix}  (looks like ours, does not parse back)`,
              "not ours  state stack  Acme  (another project's, not read)",
              "",
            ],
            "\n",
          ),
        );
        expect(run.exitCode).toBe(1);
      }),
    );

    cli.effect("refuses to deploy a missing state store, and reports the census incomplete", () =>
      Effect.gen(function* () {
        const run = yield* runCli({ ...empty, store: "missing" }, ["census"]);

        expect(run.stdout).toBe("");
        expect(run.stderr).toContain(
          `census incomplete: opening the state store asked to run "Deploying Cloudflare State Store 'alchemy-state-store'", and the census refuses every task Alchemy asks to run`,
        );
        expect(run.stderr).toContain(
          "the account has no state store.\n  To clear it, run `alchemy state bootstrap --backend cloudflare` with the same --profile as the census, which deploys the account's shared state store, then run the census again. The census itself changes nothing in the account.",
        );
        expect(run.deployed).toBe(false);
        expect(run.exitCode).toBe(1);
      }),
    );

    cli.effect("reports a missing state store incomplete in CI too, with the command that bootstraps it", () =>
      Effect.gen(function* () {
        const run = yield* runCli({ ...empty, store: "missing" }, ["census"], { CI: "true" });

        expect(run.stderr).toContain(
          "census incomplete: the state store did not open: Cloudflare State Store 'alchemy-state-store' not found.",
        );
        expect(run.stderr).toContain(
          "To clear it, run `alchemy state bootstrap --backend cloudflare` with the same --profile as the census, which deploys the account's shared state store, then run the census again. The census itself changes nothing in the account.",
        );
        expect(run.stderr).not.toContain("--yes");
        expect(run.deployed).toBe(false);
        expect(run.exitCode).toBe(1);
      }),
    );

    cli.effect("reports a sending subdomain no state row of ours names, on --stage prod too", () =>
      Effect.gen(function* () {
        const run = yield* runCli({ ...empty, objects: [sending("mail.example.com", "zone-1")] }, [
          "census",
          "--stage",
          "prod",
        ]);

        expect(run.stdout).toBe(
          Array.join(
            [
              "census of stage prod: 0 standing, 1 left over",
              "unattributed  Cloudflare.Email.SendingSubdomain  mail.example.com  (no state row of ours names it, and it is on MAIL_ZONE_ID, which notOursSending may not list; it fails every census until it is removed or a deploy of ours records it)",
              "",
            ],
            "\n",
          ),
        );
        expect(run.exitCode).toBe(1);
      }),
    );

    cli.effect(
      "keeps a sending subdomain its prod row names, and holds it to empty under --stage prod",
      () =>
        Effect.gen(function* () {
          const account: Fixture = {
            ...empty,
            // The same domain on another zone is not the one the row names.
            objects: [sending("mail.example.com", "zone-1"), sending("mail.example.com", "zone-2")],
            rows: [
              {
                stack: "Pourover",
                stage: "prod",
                fqn: "MailSending",
                type: "Cloudflare.Email.SendingSubdomain",
                instanceId,
                attr: { subdomainId: "s", zoneId: "zone-1", name: "mail.example.com" },
              },
            ],
          };

          const every = yield* runCli(account, ["census"]);
          const prod = yield* runCli(account, ["census", "--stage", "prod"]);
          const dev = yield* runCli(account, ["census", "--stage", "dev"]);

          const unnamed =
            "unattributed  Cloudflare.Email.SendingSubdomain  mail.example.com  (no state row of ours names it, and its name is not generated; if it is another project's, list its zone and domain in notOursSending)";

          expect([every.stdout, prod.stdout, dev.stdout]).toStrictEqual([
            Array.join(
              [
                "census: 1 standing, 1 left over",
                "standing  prod  Cloudflare.Email.SendingSubdomain  mail.example.com  (Pourover)",
                unnamed,
                "",
              ],
              "\n",
            ),
            Array.join(
              [
                "census of stage prod: 0 standing, 3 left over",
                "left over  prod  Cloudflare.Email.SendingSubdomain  mail.example.com  (Pourover MailSending: stage must hold nothing)",
                "left over  prod  state row  Pourover MailSending  (stage must hold nothing)",
                unnamed,
                "",
              ],
              "\n",
            ),
            Array.join(["census of stage dev: 0 standing, 1 left over", unnamed, ""], "\n"),
          ]);
          expect([every.exitCode, prod.exitCode, dev.exitCode]).toStrictEqual([1, 1, 1]);
        }),
      { timeout: 60_000 },
    );

    cli.effect("lists another project's sending subdomain only by its exact zone and domain", () =>
      Effect.gen(function* () {
        const run = yield* runCli(
          { ...empty, objects: [sending("news.other.example", "zone-9"), sending("news.other.example", "zone-2")] },
          ["census"],
        );

        expect(run.stdout).toBe(
          Array.join(
            [
              "census: 0 standing, 1 left over",
              "unattributed  Cloudflare.Email.SendingSubdomain  news.other.example  (no state row of ours names it, and its name is not generated; if it is another project's, list its zone and domain in notOursSending)",
              "not ours  Cloudflare.Email.SendingSubdomain  news.other.example  (listed: the newsletter project's)",
              "",
            ],
            "\n",
          ),
        );
        expect(run.exitCode).toBe(1);
      }),
    );

    cli.effect(
      "refuses a sending list entry on the mail zone or domain it runs with, and checks nothing",
      () =>
        Effect.gen(function* () {
          // A list call that fails would make a census that ran print "census incomplete".
          const account: Fixture = { ...empty, failures: [{ source: "Cloudflare.Worker", message: "unreachable" }] };

          const sameZone = yield* runCli(account, ["census"], { MAIL_ZONE_ID: "zone-9" });
          const sameDomain = yield* runCli(account, ["census"], { MAIL_FROM: "auth@news.other.example" });
          // DNS names compare without case and without the root's trailing dot.
          const mixedCase = yield* runCli(account, ["census"], { MAIL_FROM: "auth@News.Other.Example" });
          const trailingDot = yield* runCli(account, ["census"], { MAIL_FROM: "auth@news.other.example." });
          const unknown = yield* runCli(account, ["census"], { MAIL_ZONE_ID: undefined, MAIL_FROM: undefined });

          const refused = "census refused: the census cannot trust its not-ours list for sending subdomains";

          expect([sameZone, sameDomain, unknown]).toMatchObject([
            { stdout: "", exitCode: 1 },
            { stdout: "", exitCode: 1 },
            { stdout: "", exitCode: 1 },
          ]);
          expect(sameZone.stderr).toContain(
            `${refused}\n  notOursSending names news.other.example on zone zone-9, which is MAIL_ZONE_ID`,
          );
          expect(sameDomain.stderr).toContain(
            `${refused}\n  notOursSending names news.other.example, the domain of MAIL_FROM`,
          );
          expect([mixedCase, trailingDot]).toMatchObject([
            { stdout: "", exitCode: 1 },
            { stdout: "", exitCode: 1 },
          ]);
          expect(mixedCase.stderr).toContain("notOursSending names news.other.example, the domain of MAIL_FROM");
          expect(trailingDot.stderr).toContain("notOursSending names news.other.example, the domain of MAIL_FROM");
          expect(unknown.stderr).toContain(
            `${refused}\n  notOursSending has entries, and the census cannot check that none of them is yours without MAIL_ZONE_ID and MAIL_FROM: export both in this shell, as prod deploys with them. The census reads the shell, not apps/infra/.env`,
          );
          expect(
            Array.map([sameZone, sameDomain, mixedCase, trailingDot, unknown], ({ stderr }) =>
              String.includes("census incomplete")(stderr),
            ),
          ).toStrictEqual([false, false, false, false, false]);
        }),
      // Five Node processes, one after another, each up to 4.6 seconds under `pnpm check`'s load (see the describe).
      { timeout: 60_000 },
    );

    cli.effect("prints a listed name as not ours, and fails on one the list does not name", () =>
      Effect.gen(function* () {
        const listedOnly = yield* runCli(
          { ...empty, objects: [worker("pourover-coffee-site"), worker("pvc-billing-api")] },
          ["census"],
        );

        const unlisted = yield* runCli({ ...empty, objects: [worker("pvc-billing-api"), worker("pv2-landing")] }, [
          "census",
        ]);

        expect(listedOnly).toMatchObject({
          stdout: Array.join(
            [
              "census: 0 standing, 0 left over",
              "not ours  Cloudflare.Worker  pourover-coffee-site  (listed: a roastery's site, not this repository's)",
              "not ours  Cloudflare.Worker  pvc-billing-api  (listed: the PVC project's Workers)",
              "",
            ],
            "\n",
          ),
          exitCode: 0,
        });
        expect(unlisted).toMatchObject({
          stdout: Array.join(
            [
              "census: 0 standing, 1 left over",
              "unattributed  Cloudflare.Worker  pv2-landing  (looks like ours, does not parse back)",
              "not ours  Cloudflare.Worker  pvc-billing-api  (listed: the PVC project's Workers)",
              "",
            ],
            "\n",
          ),
          exitCode: 1,
        });
      }),
    );

    cli.effect("never reads the not-ours list for a name that parses as ours", () =>
      Effect.gen(function* () {
        // The catalogue's list wrongly holds the prefix `PvAuthTest-MailRecords-`; a name of ours with it is still ours.
        const run = yield* runCli(
          {
            ...empty,
            objects: [{ type: "Cloudflare.KV.Namespace", name: `PvAuthTest-MailRecords-t0a1b2-${suffix}` }],
          },
          ["census"],
        );

        expect(run.stdout).toContain("left over  t0a1b2  Cloudflare.KV.Namespace");
        expect(run.exitCode).toBe(1);
      }),
    );

    cli.effect("never lists a name Alchemy could have generated, or a hosted object whose host is not listable", () =>
      Effect.gen(function* () {
        // A name of a stack the catalogue dropped; one cut to the Worker's 54 characters, its hash before the suffix;
        // a Workflow whose host is unknown; and one whose host has a generated suffix. A prefix entry matches each.
        const cut = `pvc-billingservice-backoffice-abcdefgh${suffix}`;
        const generatedHost = `pvc-api-dev-${suffix}`;

        const run = yield* runCli(
          {
            ...empty,
            objects: [
              worker(`pvgone-api-t0a1b2-${suffix}`),
              worker(cut),
              { type: "Cloudflare.Workflow", name: "pvc-billing-api-billingflow-1a2b3c4d" },
              { type: "Cloudflare.Workflow", name: `${generatedHost}-flow-1a2b3c4d`, host: generatedHost },
            ],
          },
          ["census"],
        );

        expect(cut.length).toBe(54);
        expect(run.stdout).toBe(
          Array.join(
            [
              "census: 0 standing, 4 left over",
              `unattributed  Cloudflare.Worker  ${cut}  (notOurs lists it, but a name Alchemy could have generated is never taken as another project's; it fails every census until it is removed or renamed)`,
              `unattributed  Cloudflare.Worker  pvgone-api-t0a1b2-${suffix}  (notOurs lists it, but a name Alchemy could have generated is never taken as another project's; it fails every census until it is removed or renamed)`,
              `unattributed  Cloudflare.Workflow  ${generatedHost}-flow-1a2b3c4d  (notOurs lists it, but a name Alchemy could have generated is never taken as another project's; it fails every census until it is removed or renamed)`,
              "unattributed  Cloudflare.Workflow  pvc-billing-api-billingflow-1a2b3c4d  (looks like ours, does not parse back)",
              "",
            ],
            "\n",
          ),
        );
        expect(run.exitCode).toBe(1);
      }),
    );

    cli.effect("lists a hosted object by its host", () =>
      Effect.gen(function* () {
        const run = yield* runCli(
          {
            ...empty,
            objects: [
              { type: "Cloudflare.Workflow", name: "pvc-billing-api-billingflow-1a2b3c4d", host: "pvc-billing-api" },
              { type: "Cloudflare.DurableObjectNamespace", name: "pvc-billing-api_Ledger", host: "pvc-billing-api" },
            ],
          },
          ["census"],
        );

        expect(run.stdout).toBe(
          Array.join(
            [
              "census: 0 standing, 0 left over",
              "not ours  Cloudflare.DurableObjectNamespace  pvc-billing-api_Ledger  (listed: the PVC project's Workers)",
              "not ours  Cloudflare.Workflow  pvc-billing-api-billingflow-1a2b3c4d  (listed: the PVC project's Workers)",
              "",
            ],
            "\n",
          ),
        );
        expect(run.exitCode).toBe(0);
      }),
    );

    cli.effect("refuses the store login, and names what clears it", () =>
      Effect.gen(function* () {
        const run = yield* runCli({ ...empty, store: "no-login" }, ["census", "--profile", "testing"]);

        expect(run.stdout).toBe("");
        expect(run.stderr).toContain(
          `census incomplete: opening the state store asked to run "Refreshing Cloudflare State Store credentials", and the census refuses every task Alchemy asks to run`,
        );
        expect(run.stderr).toContain(
          "run `pnpm --filter @pourover/infra exec alchemy state ls --backend cloudflare --profile testing` once on",
        );
        expect(run.stderr).toContain("It logs in by uploading a short-lived probe script to");
        expect(run.stderr).toContain(
          "If the store is out of date, it then asks to upgrade it, with yes as the\n  default answer; yes upgrades the account's shared state store in place. The census itself changes nothing in",
        );
        expect(run.stderr).toContain("a census there cannot complete");
        expect(run.deployed).toBe(false);
        expect(run.exitCode).toBe(1);
      }),
    );

    cli.effect("fails as incomplete on a state row whose instance id it cannot read", () =>
      Effect.gen(function* () {
        const run = yield* runCli(
          {
            ...empty,
            rows: [{ stack: "Pourover", stage: "prod", fqn: "Auth", type: "Cloudflare.Worker", instanceId: "zz" }],
          },
          ["census"],
        );

        expect(run.stderr).toContain("state: Pourover/prod Auth: a state row the census cannot read");
        expect(run.exitCode).toBe(1);
      }),
    );

    cli.effect("lists a Durable Object namespace whose host it cannot read as unattributed", () =>
      Effect.gen(function* () {
        const run = yield* runCli(
          { ...empty, objects: [{ type: "Cloudflare.DurableObjectNamespace", name: "abcdef0123" }] },
          ["census"],
        );

        expect(run.stdout).toBe(
          Array.join(
            [
              "census: 0 standing, 1 left over",
              "unattributed  Cloudflare.DurableObjectNamespace  abcdef0123  (looks like ours, does not parse back)",
              "",
            ],
            "\n",
          ),
        );
        expect(run.exitCode).toBe(1);
      }),
    );

    cli.effect("reads a stage as Alchemy spells it in a name, and finds its objects and its rows alike", () =>
      Effect.gen(function* () {
        const run = yield* runCli(
          {
            ...empty,
            objects: [{ type: "Cloudflare.R2.Bucket", name: `pourovergithub-demos-live-mark-${suffix}` }],
            rows: [
              { stack: "PouroverGithub", stage: "live_mark", fqn: "Demos", type: "Cloudflare.R2.Bucket", instanceId },
            ],
          },
          ["census", "--stage", "live-mark"],
        );

        expect(run.stdout).toBe(
          Array.join(
            [
              "census of stage live_mark: 0 standing, 2 left over",
              `left over  live-mark  Cloudflare.R2.Bucket  pourovergithub-demos-live-mark-${suffix}  (PouroverGithub Demos: stage must hold nothing)`,
              "left over  live_mark  state row  PouroverGithub Demos  (stage must hold nothing)",
              "",
            ],
            "\n",
          ),
        );
        expect(run.exitCode).toBe(1);
      }),
    );

    cli.effect("refuses a stage no stack deploys on, and checks nothing", () =>
      Effect.gen(function* () {
        const run = yield* runCli(empty, ["census", "--stage", "nope"]);

        expect(run.stdout).toBe("");
        expect(run.stderr).toContain('census: no stack deploys on stage "nope"');
        expect(run.exitCode).toBe(1);
      }),
    );

    cli.effect("accepts a run stage, which no stack lists", () =>
      Effect.gen(function* () {
        const run = yield* runCli(empty, ["census", "--stage", "t0a1b2"]);

        expect(run).toMatchObject({ stdout: "census of stage t0a1b2: 0 standing, 0 left over\n", exitCode: 0 });
      }),
    );

    cli.effect("fails without a subcommand", () =>
      Effect.gen(function* () {
        const run = yield* runCli(empty, []);

        expect(run.stdout).toBe("");
        expect(run.stderr).toContain("teardown: name a subcommand, such as census");
        expect(run.exitCode).toBe(1);
      }),
    );

    cli.effect("prints why the account did not open", () =>
      Effect.gen(function* () {
        const run = yield* runCli({ ...empty, store: "broken" }, ["census"]);

        expect(run.stderr).toContain("census could not start:");
        expect(run.stderr).toContain("the stand-in store is broken");
        expect(run.exitCode).toBe(1);
      }),
    );
  });
});
