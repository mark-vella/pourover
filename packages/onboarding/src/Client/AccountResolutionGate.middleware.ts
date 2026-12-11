import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import type { AccountResolutionAuthority } from "./AccountResolutionAuthority.context.ts";

/** Middleware that requires every command sender to supply its AccountResolutionAuthority (@alchemy.run/domain src/Command.ts:34-38). */
export class AccountResolutionGate extends RpcMiddleware.Service<
  AccountResolutionGate,
  { provides: AccountResolutionAuthority }
>()("Pourover/Onboarding/AccountResolutionGate") {}
