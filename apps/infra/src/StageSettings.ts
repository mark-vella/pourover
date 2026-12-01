import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { AccountResolution } from "@pourover/onboarding/Client/AccountResolutionAuthority.context";

import type { ClientMaintenanceSettings } from "./composeClientMaintenance.ts";

export const DeployStage = Schema.Literals(["prod", "dev"]);

export type DeployStage = typeof DeployStage.Type;

export const deployStage = Effect.gen(function* () {
  const stageName = yield* Alchemy.Stage;

  return yield* Schema.decodeUnknownEffect(DeployStage)(stageName).pipe(Effect.orDie);
});

export interface StageSettings {
  readonly accountResolution: AccountResolution;
  readonly clientMaintenance: Option.Option<ClientMaintenanceSettings>;
}

export const stageSettings: Readonly<Record<DeployStage, StageSettings>> = {
  prod: { accountResolution: "retry", clientMaintenance: Option.none() },
  dev: { accountResolution: "retry", clientMaintenance: Option.none() },
};
