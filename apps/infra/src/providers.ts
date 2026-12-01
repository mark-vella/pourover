import * as Layer from "effect/Layer";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Drizzle from "@alchemy.run/drizzle";
import * as Planetscale from "@alchemy.run/planetscale";

import { AuthRuntimeGrantsProvider } from "@pourover/backend/auth/AuthRuntimeGrants";
import { GrantAdminConnection } from "@pourover/backend/auth/GrantAdminConnection";

// A Stack that hosts a Domain model on Cloudflare registers Domain's providers beside Cloudflare's: a model with a
// View declares a `Cloudflare.Domain.Backfill`, and without them the deploy fails with `Provider not found`
// (`@alchemy.run/domain/src/Cloudflare/Providers.ts:11-16`).
export const cloudflareDomainProviders = Layer.mergeAll(Cloudflare.providers(), DomainCloudflare.providers());

export const platformProviders = Layer.mergeAll(
  cloudflareDomainProviders,
  Drizzle.providers(),
  // @effect-diagnostics-next-line layerMergeAllWithDependencies:off -- Alchemy supplies HttpClient to every provider; PlanetScale's exported client is not an inter-provider dependency.
  Planetscale.providers(),
);

export const providers = AuthRuntimeGrantsProvider.pipe(
  Layer.provide(GrantAdminConnection.planetscale),
  Layer.provideMerge(platformProviders),
);
