import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import type { CaseReapplyAuthority } from "./CaseReapplyAuthority.context.ts";

/** Middleware that requires every command sender to supply its CaseReapplyAuthority (@alchemy.run/domain src/Command.ts:34-38). */
export class CaseReapplyGate extends RpcMiddleware.Service<CaseReapplyGate, { provides: CaseReapplyAuthority }>()(
  "Pourover/Onboarding/CaseReapplyGate",
) {}
