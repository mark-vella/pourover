import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Record from "effect/Record";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Planetscale from "@alchemy.run/planetscale";
import { describe, expect, it } from "@effect/vitest";

import { AuthHyperdrive } from "../../src/auth/AuthHyperdrive.ts";
import { AuthRuntimeGrants } from "../../src/auth/AuthRuntimeGrants.ts";
import { runtimeAuthHyperdrive } from "../../src/auth/worker.ts";

const stack = () =>
  Layer.mergeAll(
    Layer.succeed(Alchemy.Stack, { name: "Pourover", stage: "dev", resources: {}, bindings: {}, actions: {} }),
    Layer.succeed(Cloudflare.Providers, { kind: "ProviderCollection", get: () => undefined, providers: {} }),
    Layer.succeed(Planetscale.Providers, { kind: "ProviderCollection", get: () => undefined, providers: {} }),
    Provider.succeed(AuthRuntimeGrants, {
      reconcile: () => Effect.die("this test only declares the resources"),
      delete: () => Effect.void,
    }),
  );

describe("AuthHyperdrive", () => {
  it.layer(stack())((withStack) => {
    withStack.effect("is declared under the binding name the deployed auth Worker reads", () =>
      Effect.gen(function* () {
        const database = yield* Planetscale.PostgresDatabase("Database", { clusterSize: "PS_5" });
        const { role, grants, hyperdrive } = yield* AuthHyperdrive(database, "main");
        const runtimeReference = yield* runtimeAuthHyperdrive;

        expect(role.LogicalId).toBe("AuthRuntimeRestricted");
        expect(role.Props.inheritedRoles).toEqual([]);
        expect(hyperdrive.LogicalId).toBe("AuthHyperdrive");
        expect(runtimeReference.LogicalId).toBe("AuthHyperdrive");
        expect(Record.keys(Output.upstreamAny(hyperdrive.Props.origin))).toEqual([grants.FQN]);
        expect(Record.keys(Output.upstreamAny(hyperdrive.Props.dev))).toEqual([grants.FQN]);
        expect(hyperdrive.Props.caching).toEqual({ disabled: true });
        expect(Record.keys(Output.upstreamAny(grants.Props.schemaRevision))).toEqual([database.FQN]);
      }),
    );
  });

  it.layer(stack())((withStack) => {
    withStack.effect("verifies a branch's grants against the branch's own migrations", () =>
      Effect.gen(function* () {
        const database = yield* Planetscale.PostgresDatabase("Database", { clusterSize: "PS_5" });
        const branch = yield* Planetscale.PostgresBranch("DatabaseBranch", { database, parentBranch: "main" });
        const { grants, hyperdrive } = yield* AuthHyperdrive(database, branch);

        expect(Record.keys(Output.upstreamAny(grants.Props.schemaRevision))).toEqual([branch.FQN]);
        expect(Record.keys(Output.upstreamAny(hyperdrive.Props.dev))).toEqual([grants.FQN]);
      }),
    );
  });
});
