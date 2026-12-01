import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";

import { UserId } from "@pourover/onboarding/UserId";

import { servicesAt } from "./servicesAt.ts";

const nobody = UserId.make("u-readiness-probe");

// Until a Worker registers in the dev registry, the registry answers a service binding with an immediate 503
// "Worker … not found" (@alchemy.run/cloudflare-runtime/src/core/registry/RegistryProxy.worker.ts:384). Only the local
// edge router waits for that registration (@alchemy.run/cloudflare/src/Workers/LocalEdge.ts:96-115); the app's
// `GATEWAY` binding does not.
export const awaitAppReady = Effect.fn("awaitAppReady")(
  function* (app: string) {
    const signedOut = yield* servicesAt(app, Option.none());

    const chainAnswers = Effect.gen(function* () {
      yield* signedOut.authSession.current;
      yield* signedOut.onboarding
        .stopReminders({ userId: nobody })
        .pipe(Effect.catchTag("Unauthorized", () => Effect.void));
    });

    yield* chainAnswers.pipe(
      Effect.retry({
        while: Predicate.or(
          Predicate.isTagged("AuthenticationUnavailable"),
          Predicate.isTagged("OnboardingUnavailable"),
        ),
        schedule: Schedule.spaced("250 millis"),
      }),
    );
  },
  Effect.scoped,
  Effect.timeout("60 seconds"),
);
