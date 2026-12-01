import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";

import * as Cloudflare from "@alchemy.run/cloudflare";

import { AccessAssertion, AccessCertificates } from "../access/AccessAssertion.ts";
import { AuthForward } from "../api/Forward.ts";
import { compatibility } from "../compatibility.ts";
import { RedactedQueryNames } from "../RedactedQueryNames.ts";
import { Backoffice } from "./Backoffice.ts";
import { BackofficeAuth } from "./BackofficeAuth.ts";
import { BackofficeRoutes } from "./BackofficeRoutes.ts";
import { BackofficeGateway } from "./binding.ts";

export const backofficeGatewayProps = (main: string) => ({
  main,
  compatibility,
  workersDev: false,
  observability: {
    enabled: true,
    logs: { enabled: true, invocationLogs: true },
    traces: { enabled: true },
    redactQueryString: true,
  },
});

export const backofficeGatewayImplementation = Effect.fnUntraced(
  function* <RCertificates>(certificates: Layer.Layer<AccessCertificates, never, RCertificates>) {
    const fetch = yield* BackofficeRoutes.pipe(
      Layer.provide(
        Backoffice.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              AuthForward.layer,
              BackofficeAuth.layer,
              AccessAssertion.layer.pipe(Layer.provide(certificates)),
            ),
          ),
        ),
      ),
      HttpRouter.toHttpEffect,
    );

    return { fetch };
  },
  // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the Worker implementation is this runtime's entry point and selects its concrete layers.
  Effect.provide(
    Layer.mergeAll(Cloudflare.Telemetry(), RedactedQueryNames).pipe(Layer.provideMerge(Alchemy.RuntimeContext.phantom)),
  ),
);

// @public -- Alchemy's generated Worker entry imports this module's default export.
export default BackofficeGateway.make(
  backofficeGatewayProps(import.meta.url),
  backofficeGatewayImplementation(AccessCertificates.layer),
);
