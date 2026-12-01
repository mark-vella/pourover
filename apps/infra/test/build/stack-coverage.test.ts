import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Record from "effect/Record";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, layer } from "@effect/vitest";

import { declaredStacks, switchesSet } from "./BuiltWorkers.ts";

// Keys the stack reads that the build test leaves unset on purpose, each with the reason it gates no Worker. A key the
// stack reads that is neither set in `switchesSet` nor named here fails the test, so a new switch that may gate a
// Worker is turned on in `BuiltWorkers.ts` before the build tests can pass.
const leftUnset: globalThis.Record<string, string> = {
  MAIL_ZONE_ID: "gates the mail sending subdomain on `prod` (`src/MailSendingSubdomain.ts`), a DNS resource",
  ALCHEMY_PHASE:
    "Alchemy's own phase, `plan` unless set to `runtime` inside a deployed Worker (`alchemy/src/Phase.ts`)",
  DOCKER_BIN: "the path of the Docker binary for Alchemy's Docker provider (`@alchemy.run/docker/src/Docker.ts`)",
  PLANETSCALE_API_BASE_URL: "the PlanetScale API endpoint (`@alchemy.run/planetscale/src/Credentials.ts`)",
};

layer(NodeServices.layer, { excludeTestServices: true })("the stack the build tests compile", (it) => {
  it.effect("reads no config key that the build tests neither set nor name as left unset", () =>
    Effect.gen(function* () {
      const stacks = yield* declaredStacks;
      const known = Array.appendAll(Record.keys(switchesSet), Record.keys(leftUnset));

      const unknown = Array.map(stacks, ({ stage, configKeys }) => ({
        stage,
        unknown: Array.filter(configKeys, (key) => !Array.contains(known, key)),
      }));

      expect(Array.flatMap(stacks, ({ configKeys }) => configKeys)).toContain("BACKOFFICE_OWNER_EMAIL");
      expect(
        unknown,
        "set each key in `switchesSet` in test/build/BuiltWorkers.ts, or name it in `leftUnset` in test/build/stack-coverage.test.ts with the reason it gates no Worker",
      ).toEqual(Array.map(stacks, ({ stage }) => ({ stage, unknown: [] })));
    }),
  );

  it.effect("declares no Worker on any stage that `prod` does not, so building `prod` builds every Worker", () =>
    Effect.gen(function* () {
      const stacks = yield* declaredStacks;

      const ids = Array.map(stacks, ({ stage, workers }) => ({
        stage,
        workers: Array.map(workers, ({ LogicalId }) => LogicalId),
      }));

      const prod = Array.flatMap(ids, ({ stage, workers }) => (stage === "prod" ? workers : []));

      const extra = Array.map(ids, ({ stage, workers }) => ({
        stage,
        extra: Array.filter(workers, (id) => !Array.contains(prod, id)),
      }));

      expect(Array.isReadonlyArrayNonEmpty(prod)).toBe(true);
      expect(extra).toEqual(Array.map(stacks, ({ stage }) => ({ stage, extra: [] })));
    }),
  );
});
