import * as Effect from "effect/Effect";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Planetscale from "@alchemy.run/planetscale";

import { authHyperdriveId } from "./authHyperdriveId.ts";
import { authRuntimeGrantsFor } from "./authRuntimeGrantsFor.ts";

export const AuthHyperdrive = Effect.fn("AuthHyperdrive")(function* (
  database: Planetscale.PostgresDatabase,
  branch: Planetscale.PostgresBranch | "main",
) {
  const role = yield* Planetscale.PostgresRole("AuthRuntimeRestricted", { database, branch, inheritedRoles: [] });
  const grants = yield* authRuntimeGrantsFor(role, branch === "main" ? database : branch);

  const hyperdrive = yield* Cloudflare.Hyperdrive.Connection(authHyperdriveId, {
    origin: grants.origin,
    dev: grants.pooledOrigin,
    caching: { disabled: true },
  });

  return { role, grants, hyperdrive };
});
