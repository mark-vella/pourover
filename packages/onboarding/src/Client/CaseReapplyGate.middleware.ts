import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import type { CaseReapplyAuthority } from "./CaseReapplyAuthority.context.ts";

/** Declaring it makes every sender provide its CaseReapplyAuthority (@alchemy.run/domain src/Command.ts:33-37). */
export class CaseReapplyGate extends RpcMiddleware.Service<CaseReapplyGate, { provides: CaseReapplyAuthority }>()(
  "Pourover/Onboarding/CaseReapplyGate",
) {}
