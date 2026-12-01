import * as Option from "effect/Option";

import { describe, expect, it } from "@effect/vitest";

import type { CloudObject } from "../src/AccountListing.ts";
import { type DeleteTarget, foreignTargets } from "../src/Ownership.ts";
import { notOursSending, stacks, suffix } from "./support/catalogue.ts";
import { logins } from "./support/world.ts";

const listed = (type: CloudObject["type"], name: string, key: string, zone?: string): CloudObject => ({
  type,
  name,
  host: Option.none(),
  zone: Option.fromNullishOr(zone),
  key: Option.some(key),
  protection: Option.none(),
});

const check = (targets: ReadonlyArray<DeleteTarget>, listing: ReadonlyArray<CloudObject> = []) =>
  foreignTargets({ stack: "PvAuthTest", stage: "dev", targets, listing, logins, stacks, notOursSending });

const ours = `pvauthtest-authhyperdrive-dev-${suffix}`;

describe("foreignTargets", () => {
  it.each([
    {
      case: "a Worker named for another stage",
      target: { fqn: "Auth", type: "Cloudflare.Worker", attributes: { workerName: `pvauthtest-auth-prod-${suffix}` } },
      says: `PvAuthTest/dev Auth: Cloudflare.Worker pvauthtest-auth-prod-${suffix} does not parse back to PvAuthTest on dev`,
    },
    {
      case: "a Hyperdrive whose own name is another project's",
      target: {
        fqn: "AuthHyperdrive",
        type: "Cloudflare.Hyperdrive",
        attributes: { name: "acme-db", hyperdriveId: "h-1" },
      },
      says: "PvAuthTest/dev AuthHyperdrive: Cloudflare.Hyperdrive acme-db does not parse back to PvAuthTest on dev",
    },
    {
      case: "a Workflow of another project's script",
      target: {
        fqn: "Backfill",
        type: "Cloudflare.Workflow",
        attributes: { workflowName: "acme-api-Backfill-1a2b", scriptName: "acme-api" },
      },
      says: "PvAuthTest/dev Backfill: Cloudflare.Workflow acme-api-Backfill-1a2b of script acme-api does not parse back to PvAuthTest on dev",
    },
    {
      case: "a type whose owner cannot be read",
      target: { fqn: "Queue", type: "Cloudflare.Queue", attributes: { queueId: "q-1" } },
      says: "PvAuthTest/dev Queue: Cloudflare.Queue is a type the teardown cannot read the owner of",
    },
    {
      case: "a row that stores attributes but not the key its delete uses",
      target: {
        fqn: "MailRecords",
        type: "Cloudflare.KV.Namespace",
        attributes: { title: `PvAuthTest-MailRecords-dev-${suffix}` },
      },
      says: "PvAuthTest/dev MailRecords: Cloudflare.KV.Namespace stores no key its delete can be checked by",
    },
  ])("refuses $case", ({ target, says }) => {
    expect(check([target])).toStrictEqual([says]);
  });

  it("refuses an id the account lists under another project's name, and passes one it does not list", () => {
    const target = {
      fqn: "AuthHyperdrive",
      type: "Cloudflare.Hyperdrive",
      attributes: { name: ours, hyperdriveId: "h-1" },
    };

    expect(check([target], [listed("Cloudflare.Hyperdrive", "acme-db", "h-1")])).toStrictEqual([
      "PvAuthTest/dev AuthHyperdrive: Cloudflare.Hyperdrive h-1 is acme-db in the account, which does not parse back to PvAuthTest on dev",
    ]);
    expect(check([target], [listed("Cloudflare.Hyperdrive", ours, "h-1")])).toStrictEqual([]);
    expect(check([target])).toStrictEqual([]);
  });

  it("refuses a sending subdomain id the account lists as another subdomain", () => {
    const target = {
      fqn: "MailSending",
      type: "Cloudflare.Email.SendingSubdomain",
      attributes: { name: "mail.example.com", zoneId: "zone-1", subdomainId: "s-1" },
    };

    expect(
      check([target], [listed("Cloudflare.Email.SendingSubdomain", "mail.example.com", "s-1", "zone-1")]),
    ).toStrictEqual([]);
    expect(
      check([target], [listed("Cloudflare.Email.SendingSubdomain", "news.other.example", "s-1", "zone-9")]),
    ).toStrictEqual([
      "PvAuthTest/dev MailSending: Cloudflare.Email.SendingSubdomain s-1 is news.other.example on zone zone-9 in the account, not the subdomain its row names",
    ]);
  });

  it("reads the grants' role by its id, and passes rows whose delete touches no account or that hold no attributes", () => {
    const grants = { fqn: "Grants", type: "Pourover.AuthRuntimeGrants", attributes: { roleId: "r-1" } };

    expect(check([grants], [listed("Planetscale.PostgresRole", "acme-role", "r-1")])).toStrictEqual([
      "PvAuthTest/dev Grants: Pourover.AuthRuntimeGrants revokes grants of role acme-role, which does not parse back to PvAuthTest on dev",
    ]);
    expect(
      check([grants], [listed("Planetscale.PostgresRole", `pvauthtest-authruntimerestricted-dev-${suffix}`, "r-1")]),
    ).toStrictEqual([]);
    expect(
      check([
        { fqn: "BetterAuthSecret", type: "Alchemy.Random", attributes: { text: "x" } },
        { fqn: "Auth", type: "Cloudflare.Worker", attributes: undefined },
      ]),
    ).toStrictEqual([]);
  });

  it("refuses a row whose delete acts in another Cloudflare account or PlanetScale organization than the login's", () => {
    const kv = {
      fqn: "MailRecords",
      type: "Cloudflare.KV.Namespace",
      attributes: { title: `PvAuthTest-MailRecords-dev-${suffix}`, namespaceId: "kv-1", accountId: "account-9" },
    };

    const role = {
      fqn: "AuthRuntimeRestricted",
      type: "Planetscale.PostgresRole",
      attributes: { name: `pvauthtest-authruntimerestricted-dev-${suffix}`, id: "r-1", organization: "elsewhere" },
    };

    expect(check([kv, role])).toStrictEqual([
      "PvAuthTest/dev MailRecords: Cloudflare.KV.Namespace is deleted in Cloudflare account account-9, not account-1, the one this login lists",
      "PvAuthTest/dev AuthRuntimeRestricted: Planetscale.PostgresRole is deleted in PlanetScale organization elsewhere, not acme, the one this login lists",
    ]);
    expect(
      check([
        { ...kv, attributes: { ...kv.attributes, accountId: "account-1" } },
        { ...role, attributes: { ...role.attributes, organization: "acme" } },
      ]),
    ).toStrictEqual([]);
  });

  it("checks a Worker by every script its delete acts on, and refuses one in a dispatch namespace", () => {
    const own = `pvauthtest-auth-dev-${suffix}`;

    const worker = (attributes: Readonly<Record<string, string>>) => ({
      fqn: "Auth",
      type: "Cloudflare.Worker",
      attributes: { workerName: own, ...attributes },
    });

    expect(
      check([worker({ versionOf: "acme-api" }), worker({ previewOf: own }), worker({ namespace: "tenants" })]),
    ).toStrictEqual([
      "PvAuthTest/dev Auth: Cloudflare.Worker acts on versionOf acme-api, which does not parse back to PvAuthTest on dev",
      "PvAuthTest/dev Auth: Cloudflare.Worker is deleted from dispatch namespace tenants, which no stack of ours deploys",
    ]);
  });

  it("checks the Domain backfill by the Workflow whose run it stops", () => {
    const backfill = {
      fqn: "Backfill",
      type: "Cloudflare.Domain.Backfill",
      attributes: { workflowName: "w-1", instanceId: "i-1", accountId: "account-1" },
    };

    const workflow = (host: string): CloudObject => ({
      type: "Cloudflare.Workflow",
      name: "w-1",
      host: Option.some(host),
      zone: Option.none(),
      key: Option.some("w-1"),
      protection: Option.none(),
    });

    expect(check([backfill], [workflow("acme-api")])).toStrictEqual([
      "PvAuthTest/dev Backfill: Cloudflare.Domain.Backfill stops a run of Workflow w-1, whose script does not parse back to PvAuthTest on dev",
    ]);
    expect(check([backfill], [workflow(`pvauthtest-onboarding-dev-${suffix}`)])).toStrictEqual([]);
    expect(check([backfill])).toStrictEqual([]);
    expect(check([{ ...backfill, attributes: { instanceId: "i-1" } }])).toStrictEqual([
      "PvAuthTest/dev Backfill: Cloudflare.Domain.Backfill stores no key its delete can be checked by",
    ]);
  });
});
