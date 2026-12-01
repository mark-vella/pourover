import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ClientCommandId, ClientCommandIdRefused, isOwnedBy } from "@pourover/onboarding/ClientCommandId";
import { CurrentActor } from "@pourover/onboarding/CurrentActor.context";
import { AuthenticationUnavailable, Session, Unauthorized } from "@pourover/onboarding/Session.middleware";

import { ActorLookup } from "../auth/ActorLookup.ts";

const decodeCommandId = Schema.decodeUnknownOption(Schema.Struct({ commandId: Schema.optional(ClientCommandId) }));

const make = Effect.gen(function* () {
  const lookup = yield* ActorLookup;

  return Session.of((effect, { headers, payload }) =>
    Effect.gen(function* () {
      const cookie = Option.getOrElse(Headers.get(headers, "cookie"), () => "");

      const actor = yield* lookup.getActor({ cookie }).pipe(Effect.mapError(() => AuthenticationUnavailable.make({})));

      if (actor === null) {
        return yield* Unauthorized.make({});
      }

      const isOwnCommandId = Option.exists(
        decodeCommandId(payload),
        ({ commandId }) => commandId === undefined || isOwnedBy(actor, commandId),
      );

      if (!isOwnCommandId) {
        return yield* ClientCommandIdRefused.make({});
      }

      return yield* Effect.provideService(effect, CurrentActor, actor);
    }),
  );
});

export const SessionLive = Layer.effect(Session, make);
