import * as Alchemy from "alchemy";
import type { RuntimeContext } from "alchemy";
import type { HttpEffect } from "alchemy/Http";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

import * as Cloudflare from "@alchemy.run/cloudflare";

import { compatibility } from "@pourover/backend/compatibility";

import { CAPABILITY, probeClient, resultBody, sqlProbeOver } from "../Probe.ts";

export const retiringHyperdriveId = "RetiringAuthHyperdrive";

export class RetiringProbe extends Cloudflare.Worker<
  RetiringProbe,
  { readonly fetch: HttpEffect<RuntimeContext | Cloudflare.Workers.WorkerEnvironment> }
>()("RetiringProbe") {}

const make = Effect.fnUntraced(function* (hyperdrive: Effect.Effect<Cloudflare.Hyperdrive.Connection>) {
  const retiring = yield* hyperdrive;
  const connection = yield* Cloudflare.Hyperdrive.Connect(retiring);
  const sql = sqlProbeOver(connection.connectionString.pipe(Effect.map(probeClient)));
  const capability = yield* Config.option(Config.Redacted(CAPABILITY));

  const fetch = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const header = request.headers["x-g2a-capability"];

    if (Option.isNone(capability) || header === undefined || header !== Redacted.value(capability.value)) {
      return HttpServerResponse.empty({ status: 404 });
    }

    switch (new URL(request.url, "http://localhost").pathname) {
      case "/sql/identity": {
        const identity = yield* Effect.result(sql.identity);

        const body = resultBody(identity);

        return yield* HttpServerResponse.json(body);
      }

      case "/sql/protected": {
        const read = yield* Effect.result(sql.protectedRead);

        const body = resultBody(read);

        return yield* HttpServerResponse.json(body);
      }

      default:
        return HttpServerResponse.empty({ status: 404 });
    }
  });

  return { fetch };
});

export const retiringProbe = (hyperdrive: Effect.Effect<Cloudflare.Hyperdrive.Connection>) =>
  RetiringProbe.make(
    { main: import.meta.url, compatibility },
    make(hyperdrive).pipe(
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the fixture Worker is its own runtime entry point.
      Effect.provide(
        Layer.mergeAll(Cloudflare.Hyperdrive.ConnectBinding, Cloudflare.Telemetry()).pipe(
          Layer.provideMerge(Alchemy.RuntimeContext.phantom),
        ),
      ),
    ),
  );

// @public -- Alchemy's generated Worker entry imports this module's default export.
export default retiringProbe(Cloudflare.Hyperdrive.Connection.ref(retiringHyperdriveId));
