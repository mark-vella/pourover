import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Layer from "effect/Layer";

import { Api } from "@pourover/api";
import { CurrentActor } from "@pourover/api/Me";
import type { Actor } from "@pourover/auth/Identity";

export type MeService = {
  readonly get: Effect.Effect<Actor, never, CurrentActor>;
};

export class Me extends Context.Service<Me, MeService>()("@pourover/backend/api/Me", {
  make: Effect.gen(function* () {
    const get = Effect.service(CurrentActor);

    return { get };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}

export const MeApiLive = HttpApiBuilder.group(Api, "me", (handlers) =>
  Effect.gen(function* () {
    const me = yield* Me;

    return handlers.handle("get", () => me.get);
  }),
);
