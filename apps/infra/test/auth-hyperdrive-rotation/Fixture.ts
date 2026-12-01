import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle";
import * as Planetscale from "@alchemy.run/planetscale";

import { ACCOUNT_WRITE_KEY } from "@pourover/backend/auth/AccountWriteKey";
import { authGrantPolicy } from "@pourover/backend/auth/AuthGrantPolicy";
import { authHyperdriveId } from "@pourover/backend/auth/authHyperdriveId";
import { AuthRuntimeGrants } from "@pourover/backend/auth/AuthRuntimeGrants";
import { AuthWorker } from "@pourover/backend/auth/binding";
import { RecordingAuthWorker } from "@pourover/backend/auth/recording/worker";

import { fixtureProviders } from "../auth-runtime-grants/Fixture.ts";
import { CAPABILITY } from "./Probe.ts";
import { RetiringProbe, retiringHyperdriveId, retiringProbe } from "./retiring/worker.ts";
import { RotationProbe, rotationProbe } from "./worker.ts";

export const stackName = "PvRotation";

export const stage = "g2rot";

export { fixtureProviders };

export type Generation = "A" | "B";

export type Rollout = {
  readonly logins: ReadonlyArray<Generation>;
  readonly granted: ReadonlyArray<Generation>;
  readonly active: Generation;
  readonly retiring: boolean;
};

const rotationDatabase = Effect.gen(function* () {
  const migrations = yield* Drizzle.Schema("AppSchema", {
    schema: "../../packages/db/src/schema/relationships.ts",
    out: "../../packages/db/migrations",
  });

  return yield* Planetscale.PostgresDatabase("RotationDatabase", {
    region: { slug: "eu-central" },
    clusterSize: "PS_5",
    replicas: 0,
    deletionProtection: false,
    migrations,
  });
});

const loginFor = (database: Planetscale.PostgresDatabase, generation: Generation) =>
  Planetscale.PostgresRole(`AuthRuntime${generation}`, { database, branch: "main", inheritedRoles: [] }).pipe(
    Effect.map((role) => [generation, role] as const),
  );

const grantsFor = (database: Planetscale.PostgresDatabase, generation: Generation, role: Planetscale.PostgresRole) =>
  AuthRuntimeGrants(`AuthRuntimeGrants${generation}`, {
    target: { organization: role.organization, database: role.database, branch: role.branch },
    role: { id: role.id, connectionUrl: role.connectionUrl, origin: role.origin, pooledOrigin: role.pooledOrigin },
    policy: authGrantPolicy,
    schemaRevision: database.migrationsHashes,
  }).pipe(Effect.map((grants) => [generation, grants] as const));

const pick = <A>(entries: ReadonlyArray<readonly [Generation, A]>, generation: Generation): Effect.Effect<A> => {
  const found = Array.findFirst(entries, ([name]) => name === generation);

  return Option.match(found, {
    onNone: () => Effect.die(`The rollout names ${generation} where it does not exist.`),
    onSome: ([, value]) => Effect.succeed(value),
  });
};

export const rotationStack = (rollout: Rollout) =>
  Alchemy.Stack(
    stackName,
    { providers: fixtureProviders, state: Cloudflare.state() },
    Effect.gen(function* () {
      const database = yield* rotationDatabase;

      const logins = yield* Effect.forEach(rollout.logins, (generation) => loginFor(database, generation), {
        concurrency: 1,
      });

      const grants = yield* Effect.forEach(
        rollout.granted,
        (generation) => pick(logins, generation).pipe(Effect.flatMap((role) => grantsFor(database, generation, role))),
        { concurrency: 1 },
      );

      const active = yield* pick(grants, rollout.active);

      const hyperdrive = yield* Cloudflare.Hyperdrive.Connection(authHyperdriveId, {
        origin: active.origin,
        caching: { disabled: true },
      });

      const served = Effect.succeed(hyperdrive);

      const { auth, probe } = yield* Effect.all({ auth: AuthWorker, probe: RotationProbe }, { concurrency: 1 }).pipe(
        // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the fixture stack is a deployment entry point, built as composeAuth builds the auth Worker into its callers' scope.
        Effect.provide(rotationProbe(served).pipe(Layer.provideMerge(RecordingAuthWorker(served)))),
      );

      yield* auth.bind`PUBLIC_APP_URL`({
        bindings: [{ type: "plain_text", name: "PUBLIC_APP_URL", text: probe.url.as<string>() }],
      });
      yield* auth.bind`PUBLIC_API_URL`({
        bindings: [{ type: "plain_text", name: "PUBLIC_API_URL", text: probe.url.as<string>() }],
      });

      const accountWriteKey = yield* Alchemy.Random("AccountWriteKey");
      const capability = yield* Alchemy.Random("ProbeCapability");

      yield* auth.bind`${ACCOUNT_WRITE_KEY}`({ env: { [ACCOUNT_WRITE_KEY]: accountWriteKey.text } });
      yield* probe.bind`${ACCOUNT_WRITE_KEY}`({ env: { [ACCOUNT_WRITE_KEY]: accountWriteKey.text } });
      yield* probe.bind`${CAPABILITY}`({ env: { [CAPABILITY]: capability.text } });

      const retiring = yield* rollout.retiring
        ? Effect.gen(function* () {
            const login = yield* pick(logins, "A");

            const connection = yield* Cloudflare.Hyperdrive.Connection(retiringHyperdriveId, {
              origin: login.origin,
              caching: { disabled: true },
            });

            const retiringConnection = Effect.succeed(connection);

            const worker = yield* RetiringProbe.pipe(
              // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the fixture stack is a deployment entry point for the test-only retiring Worker.
              Effect.provide(retiringProbe(retiringConnection)),
            );

            yield* worker.bind`${CAPABILITY}`({ env: { [CAPABILITY]: capability.text } });

            return { url: worker.url, workerName: worker.workerName, hyperdriveId: connection.hyperdriveId };
          })
        : Effect.succeed(null);

      return {
        target: { organization: database.organization, database: database.name, branch: "main" as const },
        logins: Array.map(logins, ([generation, role]) => ({
          generation,
          id: role.id,
          username: role.username,
          connectionUrl: role.connectionUrl,
          connectionUrlPooled: role.connectionUrlPooled,
        })),
        grants: Array.map(grants, ([generation, granted]) => ({
          generation,
          principal: granted.principal,
          managed: granted.managed,
          originUser: granted.origin.user,
        })),
        active: rollout.active,
        hyperdrive: { id: hyperdrive.hyperdriveId, name: hyperdrive.name },
        probeUrl: probe.url,
        workers: { auth: auth.workerName, probe: probe.workerName },
        retiring,
        capability: capability.text,
      };
    }),
  );
