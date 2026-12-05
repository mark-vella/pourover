import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";

import * as Cloudflare from "@alchemy.run/cloudflare";

import { ActorLookup } from "../auth/ActorLookup.ts";
import { compatibility } from "../compatibility.ts";
import { RedactedQueryNames } from "../RedactedQueryNames.ts";
import { AuthenticationLive } from "./Authentication.ts";
import { AuthRateLimit } from "./AuthRateLimit.ts";
import { AuthForward, OnboardingForward } from "./Forward.ts";
import { GatewayRoutes } from "./GatewayRoutes.ts";

export default class ApiWorker extends Cloudflare.Worker<ApiWorker>()(
  "Api",
  {
    main: import.meta.url,
    compatibility,
    // The one public address of the API for clients outside the browser, such as the native app. A version's own
    // preview URL serves no client, so it is off; the stable URL that `url` names stays.
    workersDev: { enabled: true, previewsEnabled: false },
    observability: {
      enabled: true,
      logs: { enabled: true, invocationLogs: true },
      traces: { enabled: true },
      redactQueryString: true,
    },
  },
  Effect.gen(function* () {
    const fetch = yield* GatewayRoutes.pipe(
      Layer.provide(
        Layer.mergeAll(
          AuthForward.layer,
          AuthRateLimit.layer,
          OnboardingForward.layer,
          AuthenticationLive.pipe(Layer.provide(ActorLookup.layer)),
        ),
      ),
      HttpRouter.toHttpEffect,
    );

    return { fetch };
  }).pipe(Effect.provide([Cloudflare.Telemetry(), RedactedQueryNames])),
) {}
