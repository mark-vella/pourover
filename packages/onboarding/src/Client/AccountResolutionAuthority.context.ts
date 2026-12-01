import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

/** `record` lets a sender record, retry and abandon account write resolutions. `retry`, the default, writes none. */
export const AccountResolution = Schema.Literals(["retry", "record"]);

export type AccountResolution = typeof AccountResolution.Type;

/**
 * The sender's parsed `ACCOUNT_RESOLUTION`. Domain carries it with each direct send to `decide`
 * (@alchemy.run/domain src/Kernel.ts:1118-1125).
 */
export class AccountResolutionAuthority extends Domain.RequestContext<AccountResolutionAuthority>()(
  "Pourover/Onboarding/AccountResolutionAuthority",
  AccountResolution,
) {}
