import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as Cloudflare from "@alchemy.run/cloudflare";

import { SendingAuthWorker } from "@pourover/backend/auth/worker";
import { SendingOnboardingWorker } from "@pourover/backend/onboarding/worker";

import { composeAuth } from "./src/composeAuth.ts";
import { MailSendingSubdomain } from "./src/MailSendingSubdomain.ts";
import { providers } from "./src/providers.ts";
import { type StageSettings, deployStage, stageSettings } from "./src/StageSettings.ts";

// Alchemy resolves an Output only inside plain objects and arrays, so an optional URL is a string or null, never an
// Option (alchemy `src/Output.ts:748-768`).
export const composePourover = Effect.fn("composePourover")(function* (settings: StageSettings) {
  const { database, branchName, authDatabase, auth, onboarding, api, app, backoffice, maintenance } =
    yield* composeAuth(SendingAuthWorker, SendingOnboardingWorker, undefined, settings);

  const mailSending = yield* MailSendingSubdomain;

  return {
    appUrl: app.url,
    apiUrl: api.url,
    backofficeUrl: Option.getOrNull(Option.map(backoffice, ({ website }) => website.url)),
    maintenanceUrl: Option.getOrNull(Option.map(maintenance, (ingress) => ingress.url)),
    authWorkerName: auth.workerName,
    onboardingWorkerName: onboarding.workerName,
    databaseId: database.id,
    branchName,
    authHyperdriveId: authDatabase.hyperdrive.hyperdriveId,
    mailSendingEnabled: Option.match(mailSending, { onNone: () => false, onSome: (subdomain) => subdomain.enabled }),
  };
});

// @public -- the Alchemy CLI loads this module's default export.
export default Alchemy.Stack(
  "Pourover",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const stage = yield* deployStage;

    return yield* composePourover(stageSettings[stage]);
  }),
);
