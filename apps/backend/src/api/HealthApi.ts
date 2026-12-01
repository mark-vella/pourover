import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { Api } from "@pourover/api";

import { Health } from "../Health.ts";

export const HealthApiLive = HttpApiBuilder.group(Api, "health", (handlers) =>
  Effect.gen(function* () {
    const health = yield* Health;

    return handlers.handle("check", () => health.check);
  }),
);
