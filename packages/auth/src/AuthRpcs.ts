import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

import { EmailAddress } from "@pourover/mail";

import { BackofficeRpcs } from "./BackofficeRpcs.ts";
import { Actor } from "./Identity.ts";

export class SessionLookupFailed extends Schema.TaggedError<SessionLookupFailed, { readonly brand: unique symbol }>()(
  "SessionLookupFailed",
  {},
) {}

const GetActor = Rpc.make("GetActor", {
  payload: { cookie: Schema.String },
  success: Schema.NullOr(Actor),
  error: SessionLookupFailed,
});

/** The gateway's group: it can name the session lookup, never an account write. */
export const AuthRpcs = RpcGroup.make(GetActor);

export class AccountUpdateFailed extends Schema.TaggedError<AccountUpdateFailed, { readonly brand: unique symbol }>()(
  "AccountUpdateFailed",
  {},
) {}

export class AccountWriteRefused extends Schema.TaggedError<AccountWriteRefused, { readonly brand: unique symbol }>()(
  "AccountWriteRefused",
  {},
) {}

/** The user does not exist, or its status is not one that `MarkOnboarded` may move to `onboarded`. */
export class AccountNotOnboardable extends Schema.TaggedError<
  AccountNotOnboardable,
  { readonly brand: unique symbol }
>()("AccountNotOnboardable", {
  reason: Schema.Literals(["missing-user", "disallowed-status"]),
}) {}

/** The deploy-time key that only the auth and Onboarding Workers hold. It stays redacted in logs and spans. */
export const AccountWriteKey = Schema.Redacted(Schema.NonEmptyString);

const MarkOnboarded = Rpc.make("MarkOnboarded", {
  payload: { userId: Schema.NonEmptyString, accountWriteKey: AccountWriteKey },
  success: Schema.Void,
  error: Schema.Union([AccountUpdateFailed, AccountWriteRefused, AccountNotOnboardable]),
});

/** No user has this id. */
export class ContactNotFound extends Schema.TaggedError<ContactNotFound, { readonly brand: unique symbol }>()(
  "ContactNotFound",
  {},
) {}

export class ContactLookupFailed extends Schema.TaggedError<ContactLookupFailed, { readonly brand: unique symbol }>()(
  "ContactLookupFailed",
  {},
) {}

const Contact = Schema.Struct({ email: Schema.Redacted(EmailAddress) });

const GetContact = Rpc.make("GetContact", {
  payload: { userId: Schema.NonEmptyString, accountWriteKey: AccountWriteKey },
  success: Contact,
  error: Schema.Union([ContactNotFound, ContactLookupFailed, AccountWriteRefused]),
});

/** The user, its sessions and its accounts are gone, whether this call or an earlier one deleted them. */
export const AccountDeleted = Schema.TaggedStruct("AccountDeleted", {});

/** The user is not a `client`. A superadmin is never deleted this way. */
export class AccountNotDeletable extends Schema.TaggedError<AccountNotDeletable, { readonly brand: unique symbol }>()(
  "AccountNotDeletable",
  {},
) {}

const DeleteAuthUser = Rpc.make("DeleteAuthUser", {
  payload: { userId: Schema.NonEmptyString, accountWriteKey: AccountWriteKey },
  success: AccountDeleted,
  error: Schema.Union([AccountUpdateFailed, AccountWriteRefused, AccountNotDeletable]),
});

/** Who to describe: a user id, or an address that Better Auth compares in lowercase. */
export const AuthUserTarget = Schema.Union([
  Schema.TaggedStruct("UserId", { userId: Schema.NonEmptyString }),
  Schema.TaggedStruct("Email", { email: Schema.Redacted(EmailAddress) }),
]).pipe(Schema.toTaggedUnion("_tag"));

export type AuthUserTarget = typeof AuthUserTarget.Type;

/** `client` is the only kind `DeleteAuthUser` deletes. */
export const AuthUserKind = Schema.Literals(["client", "not-client"]);

export type AuthUserKind = typeof AuthUserKind.Type;

const AuthUserDescription = Schema.Struct({ userId: Schema.NonEmptyString, kind: AuthUserKind });

/** No user has this id or this address. */
export class AuthUserMissing extends Schema.TaggedError<AuthUserMissing, { readonly brand: unique symbol }>()(
  "AuthUserMissing",
  {},
) {}

export class AuthUserLookupFailed extends Schema.TaggedError<AuthUserLookupFailed, { readonly brand: unique symbol }>()(
  "AuthUserLookupFailed",
  {},
) {}

const DescribeAuthUser = Rpc.make("DescribeAuthUser", {
  payload: { target: AuthUserTarget, accountWriteKey: AccountWriteKey },
  success: AuthUserDescription,
  error: Schema.Union([AuthUserMissing, AuthUserLookupFailed, AccountWriteRefused]),
});

/**
 * The Onboarding Worker's group. The auth Worker refuses a `MarkOnboarded`, a `GetContact`, a `DeleteAuthUser` or a
 * `DescribeAuthUser` without the account write key.
 */
export const AccountWriteRpcs = RpcGroup.make(MarkOnboarded, GetContact, DeleteAuthUser, DescribeAuthUser);

/** Everything the auth Worker serves on its one native `call`. */
export const AuthWorkerRpcs = AuthRpcs.merge(AccountWriteRpcs).merge(BackofficeRpcs);
