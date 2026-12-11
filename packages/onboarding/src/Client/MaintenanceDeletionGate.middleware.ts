import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import type { MaintenanceDeletionAuthority } from "./MaintenanceDeletionAuthority.context.ts";

/** Middleware that requires every command sender to supply its MaintenanceDeletionAuthority (@alchemy.run/domain src/Command.ts:34-38). */
export class MaintenanceDeletionGate extends RpcMiddleware.Service<
  MaintenanceDeletionGate,
  { provides: MaintenanceDeletionAuthority }
>()("Pourover/Onboarding/MaintenanceDeletionGate") {}
