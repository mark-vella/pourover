import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { describe, it } from "@effect/vitest";

import { fastDriver } from "./fastDriver.ts";
import { scenarios } from "./retention/scenarios.ts";

describe("account case retention scenarios, fast: the in-process host on a virtual clock", () => {
  for (const scenario of scenarios) {
    it.effect(scenario.title, () =>
      Layer.build(fastDriver(scenario.world)).pipe(
        Effect.flatMap((driver) => Effect.provideContext(scenario.run, driver)),
        Effect.scoped,
      ),
    );
  }
});
