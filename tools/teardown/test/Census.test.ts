import * as Provisioning from "alchemy/State/Provisioning";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { describe, expect, it } from "@effect/vitest";

import { storeProblem } from "../src/Census.ts";

describe("storeProblem", () => {
  it.effect("names the command that upgrades an outdated store, and says it changes the store", () =>
    Effect.gen(function* () {
      // Alchemy's own answer for an outdated store nobody confirmed upgrading, in CI or out of it.
      const error = yield* Provisioning.upgradeOutdated(
        { backend: "cloudflare", label: "Cloudflare State Store 'alchemy-state-store'", observed: 3, expected: 4 },
        Effect.die("upgraded"),
      ).pipe(Effect.catchTag("StateStoreError", Effect.succeed), Effect.orDie);

      expect(storeProblem(error)).toStrictEqual({
        problem: "Cloudflare State Store 'alchemy-state-store' is out of date (expected v4, observed v3).",
        action: Option.some(
          "run `alchemy state bootstrap --backend cloudflare` with the same --profile as the census, which upgrades the account's shared state store in place, then run the census again. The census itself changes nothing in the account",
        ),
      });
    }),
  );
});
