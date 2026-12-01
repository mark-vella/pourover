import * as Context from "effect/Context";
import * as Duration from "effect/Duration";

/**
 * How long BackofficeGateway waits for each call to the auth Worker before it answers its unavailable error. Every
 * stage keeps the 10-second default, which no deployable entry provides and
 * `apps/backend/test/backoffice/BackofficeAuth.test.ts` holds by behaviour. Only a local test fixture shortens it
 * (`apps/infra/test/local/backoffice/gateway/worker.ts`), and `apps/infra/test/node/backoffice/call-deadline.test.ts`
 * fails when any other source a stage is built from names it.
 */
export const BackofficeCallDeadline = Context.Reference<Duration.Duration>(
  "@pourover/backend/backoffice/BackofficeCallDeadline",
  { defaultValue: () => Duration.seconds(10) },
);
