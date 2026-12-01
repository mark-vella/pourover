import * as Alchemy from "alchemy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import type * as Cloudflare from "@alchemy.run/cloudflare";

import ApiWorker from "@pourover/backend";
import { ACCOUNT_WRITE_KEY } from "@pourover/backend/auth/AccountWriteKey";
import { AuthHyperdrive } from "@pourover/backend/auth/AuthHyperdrive";
import { AuthWorker } from "@pourover/backend/auth/binding";
import { BackofficeGateway } from "@pourover/backend/backoffice/binding";
import BackofficeGatewayWorker from "@pourover/backend/backoffice/worker";
import { compatibility } from "@pourover/backend/compatibility";
import { ACCOUNT_RESOLUTION } from "@pourover/backend/onboarding/AccountStatus";
import { OnboardingWorker } from "@pourover/backend/onboarding/binding";
import { WwwApp } from "@pourover/www-app/binding";

import { type TestStackAuthRateLimit, bindAuthRateLimit } from "./AuthRateLimit.ts";
import { composeBackoffice, readBackofficeSetup } from "./Backoffice.ts";
import { composeClientMaintenance } from "./composeClientMaintenance.ts";
import { Database, type DatabaseHandles } from "./Database.ts";
import type { StageSettings } from "./StageSettings.ts";

export type AuthWorkerEntry<R> = (
  hyperdrive: Effect.Effect<Cloudflare.Hyperdrive.Connection>,
) => Layer.Layer<AuthWorker, never, R>;

/** A stage passes its `StageSettings` row; only a test stack adds `testStackAuthRateLimit`. */
export interface ComposeAuthSettings extends StageSettings {
  readonly testStackAuthRateLimit?: TestStackAuthRateLimit;
}

type AuthWorkerResource = Effect.Success<typeof AuthWorker>;

type OnboardingWorkerResource = Effect.Success<typeof OnboardingWorker>;

const bindAppUrls = Effect.fn("bindAppUrls")(function* ({
  auth,
  onboarding,
  api,
  app,
}: {
  readonly auth: AuthWorkerResource;
  readonly onboarding: OnboardingWorkerResource;
  readonly api: Effect.Success<typeof ApiWorker>;
  readonly app: Effect.Success<ReturnType<typeof WwwApp>>;
}) {
  yield* auth.bind`PUBLIC_APP_URL`({
    bindings: [{ type: "plain_text", name: "PUBLIC_APP_URL", text: app.url.as<string>() }],
  });

  yield* onboarding.bind`PUBLIC_APP_URL`({
    bindings: [{ type: "plain_text", name: "PUBLIC_APP_URL", text: app.url.as<string>() }],
  });

  yield* auth.bind`PUBLIC_API_URL`({
    bindings: [{ type: "plain_text", name: "PUBLIC_API_URL", text: api.url.as<string>() }],
  });
});

const bindAccountResolution = Effect.fn("bindAccountResolution")(function* ({
  onboarding,
  accountResolution,
}: {
  readonly onboarding: OnboardingWorkerResource;
  readonly accountResolution: StageSettings["accountResolution"];
}) {
  if (accountResolution === "record") {
    yield* onboarding.bind`${ACCOUNT_RESOLUTION}`({
      bindings: [{ type: "plain_text", name: ACCOUNT_RESOLUTION, text: accountResolution }],
    });
  }
});

// Only these two Workers hold the key, so only the Onboarding Worker can complete MarkOnboarded on the auth
// Worker's shared native `call`. Alchemy deploys a Redacted env value as `secret_text`.
const bindAccountWriteKey = Effect.fn("bindAccountWriteKey")(function* ({
  auth,
  onboarding,
}: {
  readonly auth: AuthWorkerResource;
  readonly onboarding: OnboardingWorkerResource;
}) {
  const accountWriteKey = yield* Alchemy.Random("AccountWriteKey");

  yield* auth.bind`${ACCOUNT_WRITE_KEY}`({ env: { [ACCOUNT_WRITE_KEY]: accountWriteKey.text } });
  yield* onboarding.bind`${ACCOUNT_WRITE_KEY}`({ env: { [ACCOUNT_WRITE_KEY]: accountWriteKey.text } });
});

export const composeAuth = Effect.fn("composeAuth")(function* <R, ROnboarding>(
  authWorker: AuthWorkerEntry<R>,
  onboardingWorker: Layer.Layer<OnboardingWorker, never, ROnboarding>,
  handles?: DatabaseHandles,
  { accountResolution, clientMaintenance, testStackAuthRateLimit }: ComposeAuthSettings = {
    accountResolution: "retry",
    clientMaintenance: Option.none(),
  },
) {
  const selected = handles === undefined ? Database : Effect.succeed(handles);
  const { database, branch, branchName } = yield* selected;
  const authDatabase = yield* AuthHyperdrive(database, branch);

  const backofficeSetup = yield* readBackofficeSetup;
  const authLayer = authWorker(Effect.succeed(authDatabase.hyperdrive));

  // On prod, the Onboarding Worker holds every client's workflow in its Durable Objects, which a delete or a
  // replacement removes for good. `protect()` refuses either before anything is deleted; `pnpm teardown prod` lifts it.
  // The Worker is declared while its layer builds, so the policy is provided to the layer, as `protect()` provides it to
  // an effect (`alchemy/src/RemovalPolicy.ts:142-147`, read at declaration in `alchemy/src/Resource.ts:578-580`).
  const stage = yield* Alchemy.Stage;

  const onboardingLayer =
    stage === "prod"
      ? onboardingWorker.pipe(Layer.provide(Layer.succeed(RemovalPolicy.RemovalPolicy, "protect")))
      : onboardingWorker;

  // The gateway's Layer and its yield hang on the same Option, so the Layer is built exactly when the gateway is.
  const backofficeGatewayLayer = Option.map(backofficeSetup, () => BackofficeGatewayWorker);
  const boundWorkers = Layer.mergeAll(onboardingLayer, ...Array.fromOption(backofficeGatewayLayer));

  const { auth, onboarding, api, maintenance, backofficeGateway } = yield* Effect.all(
    {
      auth: AuthWorker,
      onboarding: OnboardingWorker,
      api: ApiWorker,
      maintenance: Effect.transposeOption(Option.map(clientMaintenance, composeClientMaintenance)),
      backofficeGateway: Effect.transposeOption(Option.map(backofficeGatewayLayer, () => BackofficeGateway)),
    },
    { concurrency: 1 },
  ).pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- composeAuth runs inside the deploy and test stack programs, the deployment entry points; it builds the caller's auth Worker from the Hyperdrive it just declared, and every Worker that binds it in that Worker's provide scope.
    Effect.provide(boundWorkers.pipe(Layer.provideMerge(authLayer))),
  );

  yield* bindAuthRateLimit(api, testStackAuthRateLimit);

  const app = yield* WwwApp(api, compatibility);

  yield* bindAppUrls({ auth, onboarding, api, app });

  yield* bindAccountResolution({ onboarding, accountResolution });

  yield* bindAccountWriteKey({ auth, onboarding });

  const backoffice = yield* Effect.transposeOption(
    Option.zipWith(backofficeSetup, backofficeGateway, (setup, gateway) => composeBackoffice(setup, auth, gateway)),
  );

  return { database, branchName, authDatabase, auth, onboarding, api, app, backoffice, maintenance };
});
