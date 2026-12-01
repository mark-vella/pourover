import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { BackofficeCallDeadline } from "@pourover/backend/backoffice/BackofficeCallDeadline";
import { BackofficeGateway } from "@pourover/backend/backoffice/binding";
import { backofficeGatewayImplementation, backofficeGatewayProps } from "@pourover/backend/backoffice/worker";

import { fixtureCertificates, keyRequests } from "../keys/certificates.ts";

// Every stage waits 10 s for a call to the auth Worker. This fixture waits 2 s, so the stalled native call of
// `backoffice-gateway.test.ts` (5 s, `../auth/worker.ts`) meets the deadline without holding the run for 12 s.
const fixtureCallDeadline = Duration.seconds(2);

export default BackofficeGateway.make(
  backofficeGatewayProps(import.meta.url),
  Effect.map(
    backofficeGatewayImplementation(fixtureCertificates).pipe(
      Effect.provideService(BackofficeCallDeadline, fixtureCallDeadline),
    ),
    ({ fetch }) => ({
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;

        if (new URL(request.url, "http://localhost").pathname === "/__fixture/keys") {
          return yield* HttpServerResponse.json(keyRequests);
        }

        return yield* fetch;
      }),
    }),
  ),
);
