import * as Array from "effect/Array";

import type { NamedType, NotOurs, NotOursSending, OwnedStack } from "../../src/OwnedName.ts";

/** Alchemy's suffix for instance id `00112233445566778899aabbccddeeff`, read from its generator's output. */
export const instanceId = "00112233445566778899aabbccddeeff";

export const suffix = "aaisem2ekvthpcez";

const declaring = (type: NamedType, ids: ReadonlyArray<string>) => Array.map(ids, (id) => ({ type, id }));

/** A catalogue shaped like Pourover's: a standing stack, a standing tooling stack and a test stack. */
export const stacks: ReadonlyArray<OwnedStack> = [
  {
    name: "Pourover",
    stages: ["prod", "dev"],
    standingStages: ["prod", "dev"],
    resources: [
      ...declaring("Cloudflare.Worker", ["Auth", "Onboarding"]),
      ...declaring("Cloudflare.Hyperdrive", ["AuthHyperdrive"]),
      ...declaring("Planetscale.PostgresDatabase", ["Database"]),
      ...declaring("Planetscale.PostgresBranch", ["DatabaseBranch"]),
      ...declaring("Planetscale.PostgresRole", ["AuthRuntimeRestricted"]),
      ...declaring("Cloudflare.Access.Application", ["BackofficeAccess"]),
    ],
  },
  {
    name: "PouroverGithub",
    stages: ["live_mark"],
    standingStages: ["live_mark"],
    resources: declaring("Cloudflare.R2.Bucket", ["Demos"]),
  },
  {
    name: "PvAuthTest",
    stages: ["dev"],
    standingStages: [],
    resources: [
      ...declaring("Cloudflare.Worker", ["Auth", "Onboarding"]),
      ...declaring("Cloudflare.Hyperdrive", ["AuthHyperdrive"]),
      ...declaring("Cloudflare.KV.Namespace", ["MailRecords"]),
      ...declaring("Planetscale.PostgresBranch", ["DatabaseBranch"]),
      ...declaring("Planetscale.PostgresRole", ["AuthRuntimeRestricted"]),
    ],
  },
];

/**
 * Another project's names that start like ours: one exact name and one prefix. Three wrong entries follow, which a real
 * list must never hold, to show that each hides nothing of ours: a prefix of `PvAuthTest`'s names, a prefix of a stack
 * of ours the catalogue no longer lists, and the domain of a sending subdomain.
 */
export const notOurs: ReadonlyArray<NotOurs> = [
  { match: "name", text: "pourover-coffee-site", reason: "a roastery's site, not this repository's" },
  { match: "prefix", text: "pvc-", reason: "the PVC project's Workers" },
  { match: "prefix", text: "PvAuthTest-MailRecords-", reason: "wrong: these are ours" },
  { match: "prefix", text: "pvgone-", reason: "wrong: a stack of ours the catalogue dropped" },
  { match: "name", text: "mail.example.com", reason: "wrong: the domain of a sending subdomain" },
];

/** Another project's sending subdomain. `Cli.test.ts` runs the census with `MAIL_ZONE_ID` `zone-1` and `MAIL_FROM` on `mail.example.com`. */
export const notOursSending: ReadonlyArray<NotOursSending> = [
  { zone: "zone-9", domain: "news.other.example", reason: "the newsletter project's" },
];

/** The production stage of the catalogue above, as `apps/infra/src/ownedStacks.ts` names Pourover's. */
export const production = { stack: "Pourover", stage: "prod", database: "Database" } as const;
