import * as Alchemy from "alchemy";
import type { RuntimeContext } from "alchemy";
import type { HttpEffect } from "alchemy/Http";
import * as Config from "effect/Config";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as Cloudflare from "@alchemy.run/cloudflare";

import { authHyperdriveId } from "@pourover/backend/auth/authHyperdriveId";
import { MailRecords, RecordedLink } from "@pourover/backend/auth/MailRecorder";
import { compatibility } from "@pourover/backend/compatibility";

import { CAPABILITY, probeClient, resultBody, sqlProbeOver } from "../auth-hyperdrive-rotation/Probe.ts";
import { groupedWriteRollback } from "./GroupedWrite.ts";

export class ServingProbe extends Cloudflare.Worker<
  ServingProbe,
  { readonly fetch: HttpEffect<RuntimeContext | Cloudflare.Workers.WorkerEnvironment> }
>()("ServingProbe") {}

const SyntheticEmail = Schema.String.check(Schema.isPattern(/^g2serve-[a-z0-9-]{1,60}@example\.com$/u));

const decodeLink = Schema.decodeUnknownOption(RecordedLink);

const authorized = (expected: Option.Option<Redacted.Redacted>, header: string | undefined) =>
  Option.isSome(expected) && header !== undefined && header === Redacted.value(expected.value);

const make = Effect.fnUntraced(function* (hyperdrive: Effect.Effect<Cloudflare.Hyperdrive.Connection>) {
  const active = yield* hyperdrive;
  const connection = yield* Cloudflare.Hyperdrive.Connect(active);
  const sql = sqlProbeOver(connection.connectionString.pipe(Effect.map(probeClient)));
  const records = yield* Cloudflare.KV.ReadNamespace(MailRecords);
  const capability = yield* Config.option(Config.Redacted(CAPABILITY));
  const random = yield* SecureRandom.SecureRandom;

  const fetch = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = new URL(request.url, "http://localhost");

    if (request.method !== "GET" || !authorized(capability, request.headers["x-g2a-capability"])) {
      return HttpServerResponse.empty({ status: 404 });
    }

    switch (url.pathname) {
      case "/sql/identity": {
        const identity = yield* Effect.result(sql.identity);

        const body = resultBody(identity);

        return yield* HttpServerResponse.json(body);
      }

      case "/sql/denied": {
        const denied = yield* Effect.result(sql.denied);

        const body = resultBody(denied);

        return yield* HttpServerResponse.json(body);
      }

      case "/auth/grouped-write": {
        // The probe mints its own address, so its cleanup can delete only the row it wrote.
        const id = yield* random.uuidV4();
        const email = `g2serve-grouped-${id}@example.com`;
        const connectionString = yield* connection.connectionString;
        const outcome = yield* Effect.result(groupedWriteRollback(connectionString, email));

        const body = resultBody(outcome);

        return yield* HttpServerResponse.json(body);
      }

      case "/mail/link": {
        const email = Schema.decodeUnknownOption(SyntheticEmail)(url.searchParams.get("email"));

        if (Option.isNone(email)) {
          return HttpServerResponse.empty({ status: 400 });
        }

        const stored = yield* records.get(email.value).pipe(Effect.orElseSucceed(() => null));
        const link = Option.flatMap(Option.fromNullishOr(stored), decodeLink);

        const shown = link.pipe(
          Option.map(({ kind, url: linkUrl }) => ({ kind, url: linkUrl })),
          Option.getOrNull,
        );

        return yield* HttpServerResponse.json(shown);
      }

      default:
        return HttpServerResponse.empty({ status: 404 });
    }
  });

  return { fetch };
});

export const servingProbe = (hyperdrive: Effect.Effect<Cloudflare.Hyperdrive.Connection>) =>
  ServingProbe.make(
    { main: import.meta.url, compatibility },
    make(hyperdrive).pipe(
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the fixture Worker is its own runtime entry point.
      Effect.provide(
        Layer.mergeAll(
          Cloudflare.Hyperdrive.ConnectBinding,
          Cloudflare.KV.ReadNamespaceBinding,
          Cloudflare.Telemetry(),
          SecureRandom.layerWebCrypto,
        ).pipe(Layer.provideMerge(Alchemy.RuntimeContext.phantom)),
      ),
    ),
  );

// @public -- Alchemy's generated Worker entry imports this module's default export.
export default servingProbe(Cloudflare.Hyperdrive.Connection.ref(authHyperdriveId));
