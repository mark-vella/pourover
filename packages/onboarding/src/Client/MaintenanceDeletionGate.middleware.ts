import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import type { MaintenanceDeletionAuthority } from "./MaintenanceDeletionAuthority.context.ts";

/** Declaring it makes every sender provide its MaintenanceDeletionAuthority (@alchemy.run/domain src/Command.ts:34-38). */
export class MaintenanceDeletionGate extends RpcMiddleware.Service<
  MaintenanceDeletionGate,
  { provides: MaintenanceDeletionAuthority }
>()("Pourover/Onboarding/MaintenanceDeletionGate") {}
