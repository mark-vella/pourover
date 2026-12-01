import * as Array from "effect/Array";

import type { NamedType, NotOurs, NotOursSending, OwnedStack } from "@pourover/teardown/OwnedName";

const declaring = (type: NamedType, ids: ReadonlyArray<string>) => Array.map(ids, (id) => ({ type, id }));

/** The stack `composeAuth` builds: every stage, and every test stack built on `composeTestStack`. */
const composedAuth = [
  ...declaring("Cloudflare.Worker", ["Auth", "Onboarding", "Api", "WwwApp"]),
  ...declaring("Cloudflare.Hyperdrive", ["AuthHyperdrive"]),
  ...declaring("Planetscale.PostgresRole", ["AuthRuntimeRestricted"]),
];

/** What `composeTestStack` adds without its own database: a branch of `prod`'s, and the recording entries' KV. */
const composedTest = [
  ...composedAuth,
  ...declaring("Planetscale.PostgresBranch", ["DatabaseBranch"]),
  ...declaring("Cloudflare.KV.Namespace", ["MailRecords", "ReminderRecords"]),
];

/**
 * Every stack this repository deploys to a cloud account, with the names Alchemy generates for it and the stages it
 * deploys on. The census reads a cloud name back through this list, and reports a name that starts like ours and does
 * not parse. `test/node/owned-names.test.ts` finds every deployed suite, compiles each one's stack, and fails when this
 * list lacks a generated name or a stage of it, or when a name would be cut and lose its stage.
 *
 * Test stacks are named `Pv…`, short enough that no generated name is cut on their stage or on a run stage.
 */
export const ownedStacks: ReadonlyArray<OwnedStack> = [
  {
    name: "Pourover",
    stages: ["prod", "dev"],
    standingStages: ["prod", "dev"],
    resources: [
      ...composedAuth,
      ...declaring("Planetscale.PostgresDatabase", ["Database"]),
      ...declaring("Planetscale.PostgresBranch", ["DatabaseBranch"]),
      ...declaring("Cloudflare.Worker", ["WwwBackoffice", "BackofficeGateway", "ClientMaintenance"]),
      ...declaring("Cloudflare.Access.Application", ["BackofficeAccess"]),
    ],
  },
  {
    // The pull request media stack, deployed by the owner as stage `live_mark`. The pr-media cut deletes its source
    // and keeps this entry, so the census still finds a stack deployed before the cut.
    name: "PouroverGithub",
    stages: ["live_mark"],
    standingStages: ["live_mark"],
    resources: declaring("Cloudflare.R2.Bucket", ["Demos"]),
  },
  { name: "PvAuthTest", stages: ["dev"], standingStages: [], resources: composedTest },
  { name: "PvOnboardTest", stages: ["dev"], standingStages: [], resources: composedTest },
  {
    name: "PvCmDrill",
    stages: ["cmdrill"],
    standingStages: [],
    resources: [
      ...declaring("Cloudflare.Worker", ["Auth", "Onboarding", "Api", "ClientMaintenance"]),
      ...declaring("Cloudflare.KV.Namespace", ["ReminderRecords"]),
    ],
  },
  {
    name: "PvRotation",
    stages: ["g2rot"],
    standingStages: [],
    resources: [
      ...declaring("Cloudflare.Worker", ["Auth", "RotationProbe", "RetiringProbe"]),
      ...declaring("Cloudflare.Hyperdrive", ["AuthHyperdrive", "RetiringAuthHyperdrive"]),
      ...declaring("Cloudflare.KV.Namespace", ["MailRecords"]),
      ...declaring("Planetscale.PostgresDatabase", ["RotationDatabase"]),
      ...declaring("Planetscale.PostgresRole", ["AuthRuntimeA", "AuthRuntimeB"]),
    ],
  },
  {
    name: "PvServing",
    stages: ["g2serve"],
    standingStages: [],
    resources: [
      ...composedAuth,
      ...declaring("Cloudflare.KV.Namespace", ["MailRecords", "ReminderRecords"]),
      ...declaring("Cloudflare.Worker", ["ServingProbe"]),
      ...declaring("Planetscale.PostgresDatabase", ["ServingDatabase"]),
    ],
  },
  {
    name: "PvRuntimeGrants",
    stages: ["grantsg1"],
    standingStages: [],
    resources: [
      ...declaring("Planetscale.PostgresDatabase", ["GrantsDatabase"]),
      ...declaring("Planetscale.PostgresRole", ["AuthRuntime", "AuthRuntimeNext"]),
    ],
  },
  {
    name: "PvPlacement",
    stages: ["euprobe"],
    standingStages: [],
    resources: declaring("Cloudflare.Worker", ["E2Placement"]),
  },
  {
    name: "PvRetention",
    stages: ["u8drill"],
    standingStages: [],
    resources: declaring("Cloudflare.Worker", ["Onboarding", "ClientMaintenance"]),
  },
];

/**
 * The stage `pnpm teardown prod` deletes, its stack, and the logical id of the database whose name it must be given.
 * `teardown stage` refuses this stage. Every test stack and `Pourover`'s `dev` branch this database
 * (`src/Database.ts`), so `teardown prod` refuses while any of them stands.
 */
export const production = { stack: "Pourover", stage: "prod", database: "Database" } as const;

/**
 * Cloud names in the account that start like ours and are another project's, each with how it is known to be. The
 * census prints a listed name as not ours instead of failing on it. It reads this list only for a name it cannot
 * attribute and that Alchemy could not have generated, and a Workflow or Durable Object namespace by its host Worker's
 * name; never for a sending subdomain. `test/node/owned-names.test.ts` fails when an entry matches a name this
 * catalogue generates. Empty until a census finds one.
 */
export const notOurs: ReadonlyArray<NotOurs> = [];

/**
 * Sending subdomains in the account that are another project's, by zone id and domain, both exact, each with how it is
 * known to be. The census reads this list only for a sending subdomain no state row of ours names. With an entry here,
 * it needs `MAIL_ZONE_ID` and `MAIL_FROM` set as prod deploys with, and refuses to run when an entry names that zone or
 * `MAIL_FROM`'s domain, because that could be ours. Empty until a census finds one.
 */
export const notOursSending: ReadonlyArray<NotOursSending> = [];
