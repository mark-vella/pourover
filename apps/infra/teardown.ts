import * as Alchemy from "alchemy";
import * as Alchemist from "alchemy/Alchemist";
import { LoggingCli } from "alchemy/Cli/LoggingCli";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Planetscale from "@alchemy.run/planetscale";
import * as NodeServices from "@effect/platform-node/NodeServices";

import { AccountListing } from "@pourover/teardown/AccountListing";
import { runTeardown } from "@pourover/teardown/Cli";
import { DatabaseGuard, DatabaseProtection } from "@pourover/teardown/DatabaseProtection";
import { type Deletion, WritingAccount } from "@pourover/teardown/Deletion";
import { Destroyer } from "@pourover/teardown/Destroyer";
import { ReadOnlyAccount } from "@pourover/teardown/ReadOnly";

import { notOurs, notOursSending, ownedStacks, production } from "./src/ownedStacks.ts";
import { providers } from "./src/providers.ts";

/**
 * A stack with no program, only the providers whose `list` the census reads. The scan never reads its state
 * (`alchemy/src/Alchemist/Nuke.ts:41-46`), and nothing deploys it.
 */
const censusStack = Alchemy.Stack(
  "PouroverCensus",
  {
    // @effect-diagnostics-next-line layerMergeAllWithDependencies:off -- Alchemy supplies HttpClient to every provider, as `src/providers.ts` notes for PlanetScale.
    providers: Layer.mergeAll(Cloudflare.providers(), Planetscale.providers()),
    state: Cloudflare.state(),
  },
  Effect.succeed({}),
);

// The account the census reads: Alchemy's scan, and the Cloudflare state store every Pourover stack deploys through
// (`alchemy state ls --backend cloudflare`, `docs/guides/database.md`), opened under the census's refusing
// `Interaction`, so a missing or outdated store, or a store login this machine does not hold, is reported rather than
// deployed, upgraded or logged in to.
const account = ({ profile }: { readonly profile: Option.Option<string> }) =>
  ReadOnlyAccount.of({
    account: Layer.mergeAll(
      AccountListing.layerScan({ stack: censusStack, profile }),
      Alchemist.State.layer({
        type: "provider",
        backend: "cloudflare",
        ...Option.match(profile, { onNone: () => ({}), onSome: (name) => ({ profile: name }) }),
      }),
    ),
    services: Alchemist.layer(),
  });

// The account the deleting commands run through, once their flags confirmed a deletion: Alchemy's own destroy over
// every provider a Pourover stack deploys with (`src/providers.ts`) and the same Cloudflare state store, under
// Alchemy's own `Interaction` and its plain-terminal plan renderer, which asks before a destroy unless `--yes` is given
// (`alchemy/src/Cli/LoggingCli.ts:229-247`). The destroy reads every planned delete back through the catalogue and the
// census's scan of the account, and lifts and restores PlanetScale's protection through the PlanetScale login.
// `test/node/owned-names.test.ts` names the types of a deployed stack these providers cannot delete; the destroy
// refuses such a stack before it plans.
const services = Layer.mergeAll(Alchemist.layer(), LoggingCli.pipe(Layer.provide(NodeServices.layer)));

const protection = ({ profile }: { readonly profile: Option.Option<string> }) =>
  DatabaseProtection.layerPlanetscale({ stack: censusStack, profile });

const writer = ({ profile, deletion }: { readonly profile: Option.Option<string>; readonly deletion: Deletion }) =>
  WritingAccount.of({
    deletion,
    account: Destroyer.layerWith({
      providers,
      state: Cloudflare.state(),
      profile,
      stacks: ownedStacks,
      notOursSending,
      production,
    }).pipe(
      Layer.provide(Layer.mergeAll(AccountListing.layerScan({ stack: censusStack, profile }), protection({ profile }))),
    ),
    services,
  });

// `teardown protect`: only the turning on of PlanetScale's protection.
const guard = ({ profile }: { readonly profile: Option.Option<string> }) =>
  DatabaseGuard.layer.pipe(Layer.provide(protection({ profile })), Layer.provide(Alchemist.layer()));

runTeardown({ stacks: ownedStacks, notOurs, notOursSending, production, account, writer, guard });
