import type * as Planetscale from "@alchemy.run/planetscale";

import { authGrantPolicy } from "./AuthGrantPolicy.ts";
import { AuthRuntimeGrants } from "./AuthRuntimeGrants.ts";

// The auth runtime login's grants on the database or branch that holds the auth tables. Every prop is an output of a
// real resource, so the grants wait for the role and for the migrations, and verify again when either changes.
// `migrated` is the database for prod's `main` and the branch for every other stage: whichever ran the migrations,
// because its `migrationsHashes` are recorded only after they applied.
export const authRuntimeGrantsFor = (
  role: Planetscale.PostgresRole,
  migrated: Planetscale.PostgresDatabase | Planetscale.PostgresBranch,
) =>
  AuthRuntimeGrants("AuthRuntimeGrants", {
    target: { organization: role.organization, database: role.database, branch: role.branch },
    role: { id: role.id, connectionUrl: role.connectionUrl, origin: role.origin, pooledOrigin: role.pooledOrigin },
    policy: authGrantPolicy,
    schemaRevision: migrated.migrationsHashes,
  });
