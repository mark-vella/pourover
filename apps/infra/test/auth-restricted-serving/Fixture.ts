import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle";
import * as Planetscale from "@alchemy.run/planetscale";

import { providers } from "../../src/providers.ts";
import { CAPABILITY } from "../auth-hyperdrive-rotation/Probe.ts";
import { composeTestStack } from "../composeTestStack.ts";
import { ServingProbe, servingProbe } from "./worker.ts";

export const stackName = "PvServing";

export const stage = "g2serve";

export { providers };

const servingDatabase = Effect.gen(function* () {
  const migrations = yield* Drizzle.Schema("AppSchema", {
    schema: "../../packages/db/src/schema/relationships.ts",
    out: "../../packages/db/migrations",
  });

  return yield* Planetscale.PostgresDatabase("ServingDatabase", {
    region: { slug: "eu-central" },
    clusterSize: "PS_5",
    replicas: 0,
    deletionProtection: false,
    migrations,
  });
});

export const servingStack = Alchemy.Stack(
  stackName,
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const database = yield* servingDatabase;

    const { authDatabase, auth, onboarding, api, app } = yield* composeTestStack({
      database,
      branch: "main",
      branchName: "main",
    });

    const hyperdrive = Effect.succeed(authDatabase.hyperdrive);

    const probe = yield* ServingProbe.pipe(
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the fixture stack is a deployment entry point for the test-only probe Worker.
      Effect.provide(servingProbe(hyperdrive)),
    );

    const capability = yield* Alchemy.Random("ProbeCapability");

    yield* probe.bind`${CAPABILITY}`({ env: { [CAPABILITY]: capability.text } });

    return {
      target: { organization: database.organization, database: database.name, branch: "main" as const },
      role: { id: authDatabase.role.id, username: authDatabase.role.username },
      grants: { principal: authDatabase.grants.principal, originUser: authDatabase.grants.origin.user },
      hyperdrive: { id: authDatabase.hyperdrive.hyperdriveId, name: authDatabase.hyperdrive.name },
      workers: {
        app: app.workerName,
        api: api.workerName,
        auth: auth.workerName,
        onboarding: onboarding.workerName,
        probe: probe.workerName,
      },
      urls: { app: app.url, api: api.url, auth: auth.url, onboarding: onboarding.url, probe: probe.url },
      capability: capability.text,
    };
  }),
);
