import * as Alchemy from "alchemy";
import * as DrizzlePg from "drizzle-orm/node-postgres";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";

import { BetterAuth, type Database } from "@alchemy.run/better-auth";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { openPostgresPool } from "@alchemy.run/sql/PostgresDriver";

import { makeRedactingAuthLogger } from "@pourover/auth/AuthLogger";
import { type AuthMail, makeAuthOptions } from "@pourover/auth/AuthOptions";
import { relations } from "@pourover/db/schema";

import { AccessAssertion, AccessCertificates } from "../access/AccessAssertion.ts";
import { readBackofficeUrl } from "../access/BackofficeAccess.ts";
import { admittedBackofficeHandlers } from "../backoffice/auth/admittedBackofficeHandlers.ts";
import { compatibility } from "../compatibility.ts";
import { MailerCloudflare } from "../mail/MailerCloudflare.ts";
import { RedactedQueryNames } from "../RedactedQueryNames.ts";
import { readAccountWriteKey } from "./AccountWriteKey.ts";
import { authBaseUrl } from "./authBaseUrl.ts";
import { authDatabase } from "./authDatabase.ts";
import { authHyperdriveId } from "./authHyperdriveId.ts";
import { runAuthRetention } from "./AuthRetention.ts";
import { AuthWorker } from "./binding.ts";
import { onlyPublicAuthRoutes } from "./PublicAuthRoutes.ts";
import { RetentionPeriods } from "./RetentionPeriods.ts";
import { sendingAuthMail } from "./sendingAuthMail.ts";
import { serveAuthRpcs } from "./Session.ts";

const hyperdriveDatabase = (hyperdrive: Effect.Effect<Cloudflare.Hyperdrive.Connection>) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const authHyperdrive = yield* hyperdrive;
      const connection = yield* Cloudflare.Hyperdrive.Connect(authHyperdrive);

      return authDatabase(
        Effect.gen(function* () {
          const connectionString = yield* connection.connectionString;
          // One connection, which a transaction holds: a query that skipped it fails after 5 s rather than wait for
          // the request to end.
          const pool = yield* openPostgresPool(Effect.succeed(connectionString), { connectionTimeoutMillis: 5_000 });

          return DrizzlePg.drizzle({ client: pool, relations });
        }),
      );
    }),
  ).pipe(Layer.provide(Cloudflare.Hyperdrive.ConnectBinding));

const baseUrl = Effect.gen(function* () {
  const alchemyPhase = yield* Alchemy.ALCHEMY_PHASE;

  if (alchemyPhase === "plan") {
    return undefined;
  }

  const app = yield* Config.URL("PUBLIC_APP_URL");
  const api = yield* Config.URL("PUBLIC_API_URL");
  const backoffice = yield* readBackofficeUrl;

  return authBaseUrl({ app, api, backoffice });
});

const make = Effect.fnUntraced(function* <R>(mail: Effect.Effect<AuthMail, Config.ConfigError, R>) {
  const logger = yield* makeRedactingAuthLogger;
  const authMail = yield* mail;
  const baseURL = yield* baseUrl;
  const retentionPeriods = yield* RetentionPeriods;

  const auth = yield* BetterAuth({
    ...makeAuthOptions({ mail: authMail, logger }),
    baseURL,
    migrate: false,
  });

  yield* Cloudflare.Workers.cron("17 * * * *", (controller) =>
    runAuthRetention(auth.auth, retentionPeriods, DateTime.makeUnsafe(controller.scheduledTime)),
  );

  const accountWriteKey = yield* readAccountWriteKey;
  const backoffice = yield* admittedBackofficeHandlers(auth);

  const call = yield* serveAuthRpcs(auth, accountWriteKey, backoffice);

  const fetch = onlyPublicAuthRoutes(auth.fetch).pipe(
    Effect.catchDefect((defect) =>
      Effect.sync(() => logger.log("error", "INTERNAL_SERVER_ERROR", defect)).pipe(
        Effect.as(HttpServerResponse.empty({ status: 500 })),
      ),
    ),
  );

  return { fetch, call };
});

export const authWorkerProps = (main: string) => ({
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

export const authWorkerImplementation = <R, ROut, RIn, EDatabase, RDatabase, RCertificates, RPeriods>(
  mail: Effect.Effect<AuthMail, Config.ConfigError, R>,
  mailServices: Layer.Layer<ROut, Config.ConfigError, RIn>,
  database: Layer.Layer<Database, EDatabase, RDatabase>,
  certificates: Layer.Layer<AccessCertificates, never, RCertificates>,
  retentionPeriods: Layer.Layer<RetentionPeriods, Config.ConfigError, RPeriods>,
) =>
  make(mail).pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the Worker implementation is this runtime's entry point and selects its concrete layers.
    Effect.provide(
      Layer.mergeAll(
        mailServices,
        database,
        AccessAssertion.layer.pipe(Layer.provide(certificates)),
        Cloudflare.Workers.CronEventSourceLive,
        retentionPeriods,
        Cloudflare.Telemetry(),
        RedactedQueryNames,
      ).pipe(Layer.provideMerge(Alchemy.RuntimeContext.phantom)),
    ),
  );

export const composeAuthWorker =
  <R, ROut, RIn>(
    main: string,
    mail: Effect.Effect<AuthMail, Config.ConfigError, R>,
    mailServices: Layer.Layer<ROut, Config.ConfigError, RIn>,
  ) =>
  (hyperdrive: Effect.Effect<Cloudflare.Hyperdrive.Connection>) =>
    AuthWorker.make(
      authWorkerProps(main),
      authWorkerImplementation(
        mail,
        mailServices,
        hyperdriveDatabase(hyperdrive),
        AccessCertificates.layer,
        RetentionPeriods.layer,
      ),
    );

export const runtimeAuthHyperdrive = Cloudflare.Hyperdrive.Connection.ref(authHyperdriveId);

export const SendingAuthWorker = composeAuthWorker(
  import.meta.url,
  sendingAuthMail,
  MailerCloudflare.pipe(Layer.provide(Cloudflare.Email.SendBinding)),
);

// @public -- Alchemy's generated Worker entry imports this module's default export.
export default SendingAuthWorker(runtimeAuthHyperdrive);
