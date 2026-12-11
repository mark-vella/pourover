import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "./UserId.ts";

/** A transient fault, such as an unreachable auth Worker, a database error or a deadline. A later attempt may land. */
export class AccountUpdateFailed extends Schema.TaggedError<AccountUpdateFailed, { readonly brand: unique symbol }>()(
  "AccountUpdateFailed",
  {},
) {}

/** The account write key is missing or refused. An operator repairs the configuration, then a later attempt may land. */
export class AccountWriteConfigurationFailed extends Schema.TaggedError<
  AccountWriteConfigurationFailed,
  { readonly brand: unique symbol }
>()("AccountWriteConfigurationFailed", {}) {}

/** Reason the auth Worker refuses to mark an account onboarded. */
export type AccountUnwritableReason = typeof AccountUnwritableReason.Type;

/** Schema for why the auth Worker refuses to mark an account onboarded. */
export const AccountUnwritableReason = Schema.Literals(["missing-user", "disallowed-status"]);

/** The auth Worker confirmed that this account cannot be marked onboarded, so writing it again cannot succeed. */
export class AccountNotWritable extends Schema.TaggedError<AccountNotWritable, { readonly brand: unique symbol }>()(
  "AccountNotWritable",
  { reason: AccountUnwritableReason },
) {}

/** The auth Worker confirmed that this account is not a client's, so deleting it again cannot succeed. */
export class AccountNotDeletable extends Schema.TaggedError<AccountNotDeletable, { readonly brand: unique symbol }>()(
  "AccountNotDeletable",
  {},
) {}

/**
 * The auth Worker's account operations. Domain types every External System operation as requiring its RuntimeContext,
 * which the host provides (@alchemy.run/domain src/ExternalSystem.ts:230-239).
 *
 * @effect-expect-leaking RuntimeContext
 */
export class AccountStatus extends Domain.ExternalSystem(
  "AccountStatus",
  {
    markOnboarded: {
      args: { userId: UserId },
      error: Schema.Union([AccountUpdateFailed, AccountWriteConfigurationFailed, AccountNotWritable]),
    },
    /** Deletes the auth user, its sessions and its accounts. A user already gone succeeds. */
    deleteAuthUser: {
      args: { userId: UserId },
      error: Schema.Union([AccountUpdateFailed, AccountWriteConfigurationFailed, AccountNotDeletable]),
    },
  },
  { description: "The auth Worker's account record: marks an account onboarded and deletes a client's auth user." },
) {}
