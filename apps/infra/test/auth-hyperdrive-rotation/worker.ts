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
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";

import { AuthForward } from "@pourover/backend/api/Forward";
import { readAccountWriteKey } from "@pourover/backend/auth/AccountWriteKey";
import { ActorLookup } from "@pourover/backend/auth/ActorLookup";
import { authHyperdriveId } from "@pourover/backend/auth/authHyperdriveId";
import { AuthWorker } from "@pourover/backend/auth/binding";
import { MailRecords, RecordedLink } from "@pourover/backend/auth/MailRecorder";
import { compatibility } from "@pourover/backend/compatibility";
import { makeAccountStatus } from "@pourover/backend/onboarding/AccountStatus";
import { UserId } from "@pourover/onboarding/UserId";

import { CAPABILITY, RunId, probeClient, resultBody, sqlProbeOver } from "./Probe.ts";

export class RotationProbe extends Cloudflare.Worker<
  RotationProbe,
  { readonly fetch: HttpEffect<RuntimeContext | Cloudflare.Workers.WorkerEnvironment> }
>()("RotationProbe") {}

const SyntheticEmail = Schema.String.check(Schema.isPattern(/^g2a-[a-z0-9-]{1,60}@example\.com$/u));

const decodeLink = Schema.decodeUnknownOption(RecordedLink);

const decodeUserId = Schema.decodeUnknownOption(UserId);

const authorized = (expected: Option.Option<Redacted.Redacted>, header: string | undefined) =>
  Option.isSome(expected) && header !== undefined && header === Redacted.value(expected.value);

const make = Effect.fnUntraced(function* (hyperdrive: Effect.Effect<Cloudflare.Hyperdrive.Connection>) {
  const active = yield* hyperdrive;
  const connection = yield* Cloudflare.Hyperdrive.Connect(active);
  const sql = sqlProbeOver(connection.connectionString.pipe(Effect.map(probeClient)));
  const records = yield* Cloudflare.KV.ReadNamespace(MailRecords);
  const { forward } = yield* AuthForward;
  const actors = yield* ActorLookup.make(Cloudflare.Workers.bindWorker(AuthWorker));
  const accounts = yield* makeAccountStatus(Cloudflare.Workers.bindWorker(AuthWorker), readAccountWriteKey, "retry");
  const capability = yield* Config.option(Config.Redacted(CAPABILITY));

  const fetch = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = new URL(request.url, "http://localhost");

    if (String.startsWith("/api/auth/")(url.pathname)) {
      return yield* forward({ request });
    }

    if (!authorized(capability, request.headers["x-g2a-capability"])) {
      return HttpServerResponse.empty({ status: 404 });
    }

    const cookie = request.headers["cookie"] ?? "";

    switch (url.pathname) {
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

      case "/sql/denied": {
        const denied = yield* Effect.result(sql.denied);

        const body = resultBody(denied);

        return yield* HttpServerResponse.json(body);
      }

      case "/sql/crud": {
        const run = Schema.decodeUnknownOption(RunId)(url.searchParams.get("run"));

        if (Option.isNone(run)) {
          return HttpServerResponse.empty({ status: 400 });
        }

        const crud = yield* Effect.result(sql.crud(run.value));

        const body = resultBody(crud);

        return yield* HttpServerResponse.json(body);
      }

      case "/auth/link": {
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

      case "/auth/actor": {
        const actor = yield* Effect.result(actors.getActor({ cookie }));

        return yield* HttpServerResponse.json(
          Result.isSuccess(actor) ? { actor: actor.success } : { failure: actor.failure._tag },
        );
      }

      case "/auth/complete": {
        const actor = yield* Effect.result(actors.getActor({ cookie }));

        const userId = Option.flatMap(
          Option.flatMap(Result.getSuccess(actor), Option.fromNullishOr),
          ({ userId: id }) => decodeUserId(id),
        );

        if (Option.isNone(userId)) {
          return yield* HttpServerResponse.json({ completed: false, reason: "no-actor" });
        }

        const marked = yield* Effect.result(accounts.markOnboarded({ userId: userId.value }));

        return yield* HttpServerResponse.json(
          Result.isSuccess(marked) ? { completed: true } : { completed: false, reason: marked.failure._tag },
        );
      }

      default:
        return HttpServerResponse.empty({ status: 404 });
    }
  });

  return { fetch };
});

export const rotationProbe = (hyperdrive: Effect.Effect<Cloudflare.Hyperdrive.Connection>) =>
  RotationProbe.make(
    { main: import.meta.url, compatibility },
    make(hyperdrive).pipe(
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the fixture Worker is its own runtime entry point.
      Effect.provide(
        Layer.mergeAll(
          AuthForward.layer,
          Cloudflare.Hyperdrive.ConnectBinding,
          Cloudflare.KV.ReadNamespaceBinding,
          Cloudflare.Telemetry(),
        ).pipe(Layer.provideMerge(Alchemy.RuntimeContext.phantom)),
      ),
    ),
  );

// @public -- Alchemy's generated Worker entry imports this module's default export.
export default rotationProbe(Cloudflare.Hyperdrive.Connection.ref(authHyperdriveId));
