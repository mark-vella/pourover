import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";

import * as Cloudflare from "@alchemy.run/cloudflare";

import { CLIENT_MAINTENANCE_PATH } from "@pourover/onboarding/ClientMaintenanceApi.api";
import { CLIENT_MAINTENANCE_DELETION_PATH } from "@pourover/onboarding/ClientMaintenanceDeletionApi.api";
import { CLIENT_MAINTENANCE_DELETION_PREVIEW_PATH } from "@pourover/onboarding/ClientMaintenanceDeletionPreview";
import { CLIENT_MAINTENANCE_INSPECT_PATH } from "@pourover/onboarding/ClientMaintenanceInspection";
import { CLIENT_MAINTENANCE_REAPPLY_PATH } from "@pourover/onboarding/ClientMaintenanceReapply";

import { compatibility } from "../../compatibility.ts";
import { RedactedQueryNames } from "../../RedactedQueryNames.ts";
import { OnboardingWorker } from "../binding.ts";
import { OnboardingTelemetry } from "../OnboardingTelemetry.ts";
import { type MediaType, withRequestBounds } from "../RequestBounds.ts";

type ServiceBinding = {
  readonly fetch: (request: Request) => Promise<Response>;
};

/** The binding's `fetch` rejected. The cause stays out of the log: it may carry the request's cookie. */
class ForwardRejected extends Schema.TaggedError<ForwardRejected, { readonly brand: unique symbol }>()(
  "ForwardRejected",
  { cause: Schema.Defect() },
) {}

const mediaTypeByPath: Record.ReadonlyRecord<string, MediaType> = {
  [CLIENT_MAINTENANCE_PATH]: "application/x-ndjson",
  [`${CLIENT_MAINTENANCE_PATH}/`]: "application/x-ndjson",
  [CLIENT_MAINTENANCE_DELETION_PATH]: "application/x-ndjson",
  [`${CLIENT_MAINTENANCE_DELETION_PATH}/`]: "application/x-ndjson",
  [CLIENT_MAINTENANCE_DELETION_PREVIEW_PATH]: "application/json",
  [CLIENT_MAINTENANCE_INSPECT_PATH]: "application/json",
  [CLIENT_MAINTENANCE_REAPPLY_PATH]: "application/json",
};

const forward = Effect.fn("ClientMaintenance.forward")(function* (original: Request) {
  const bounded = yield* HttpServerRequest.HttpServerRequest;
  const body = yield* bounded.arrayBuffer;
  const env = yield* Cloudflare.Workers.WorkerEnvironment;
  // oxlint-disable-next-line typescript/no-unsafe-assignment -- WorkerEnvironment is Alchemy's `Record<string, any>`; the ingress binds OnboardingWorker under this name, a service binding.
  const binding: ServiceBinding | undefined = env[OnboardingWorker.LogicalId];
  const target = yield* Effect.fromNullishOr(binding);

  const response = yield* Effect.tryPromise({
    try: () => target.fetch(new Request(original, { method: "POST", body })),
    catch: (cause) => ForwardRejected.make({ cause }),
  });

  return HttpServerResponse.raw(response, { status: response.status });
});

export const ingressFetch = Effect.gen(function* () {
  const incoming = yield* HttpServerRequest.HttpServerRequest;
  const mediaType = Record.get(mediaTypeByPath, incoming.url);

  if (Option.isNone(mediaType) || incoming.method !== "POST" || Headers.has(incoming.headers, "upgrade")) {
    return HttpServerResponse.empty({ status: 404 });
  }

  const original = yield* HttpServerRequest.toWeb(incoming);

  return yield* withRequestBounds(forward(original), mediaType.value);
}).pipe(
  Effect.tapError((error) =>
    Effect.logWarning("Client maintenance forward failed").pipe(
      Effect.annotateLogs({ binding: OnboardingWorker.LogicalId, error: error._tag }),
    ),
  ),
  Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503 })),
  Effect.tap(({ status }) =>
    Effect.logInfo("Client maintenance ingress answered").pipe(Effect.annotateLogs({ status })),
  ),
);

export default class ClientMaintenanceIngress extends Cloudflare.Worker<ClientMaintenanceIngress>()(
  "ClientMaintenance",
  {
    main: import.meta.url,
    compatibility,
    workersDev: { enabled: true, previewsEnabled: false },
    observability: {
      enabled: true,
      logs: { enabled: true, invocationLogs: true },
      traces: { enabled: true },
      redactQueryString: true,
    },
  },
  Effect.gen(function* () {
    yield* Cloudflare.Workers.bindWorker(OnboardingWorker);

    return { fetch: ingressFetch };
  }).pipe(Effect.provide([OnboardingTelemetry, RedactedQueryNames])),
) {}
