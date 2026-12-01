import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import type { BetterAuthApiError } from "@alchemy.run/better-auth";

import { Actor } from "@pourover/auth";
import { logRedactedCause } from "@pourover/auth/AuthLogger";
import {
  AccountDeleted,
  AccountNotDeletable,
  AccountNotOnboardable,
  AccountUpdateFailed,
  AccountWriteRefused,
  AuthUserLookupFailed,
  AuthUserMissing,
  AuthUserTarget,
  AuthWorkerRpcs,
  ContactLookupFailed,
  ContactNotFound,
  SessionLookupFailed,
} from "@pourover/auth/AuthRpcs";
import type { AccountStatus } from "@pourover/auth/Identity";
import { EmailAddress } from "@pourover/mail";

import { type BackofficeHandlers, backofficeUnavailable } from "../backoffice/auth/BackofficeHandlers.ts";
// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- This factory builds a transport handler, not an Effect service implementation.
import { makeCloudflareNativeRpcHandler } from "../rpc/CloudflareNativeRpcHandler.ts";
import { accountWriteKeysMatch } from "./AccountWriteKey.ts";

export type SessionQuery = {
  readonly headers: Headers;
  readonly query: { readonly disableCookieCache: true; readonly disableRefresh: true };
};

export type FoundSession = {
  readonly user: {
    readonly id: string;
    readonly role?: string | null | undefined;
    readonly status?: string | null | undefined;
  };
  readonly session: { readonly createdAt: Date; readonly impersonatedBy?: string | null | undefined };
};

export type GetSession<R> = (query: SessionQuery) => Effect.Effect<FoundSession | null, BetterAuthApiError, R>;

export type OnboardingUpdate = {
  readonly model: "user";
  readonly where: [
    { readonly field: "id"; readonly value: string },
    { readonly field: "status"; readonly operator: "in"; readonly value: globalThis.Array<AccountStatus> },
  ];
  readonly update: { readonly status: "onboarded" };
};

export type AuthUserDeletion = {
  readonly model: "user";
  readonly where: [
    { readonly field: "id"; readonly value: string },
    { readonly field: "role"; readonly value: "client" },
  ];
};

type MagicLinkSearch = {
  readonly model: "verification";
  readonly where: [
    { readonly field: "identifier"; readonly operator: "starts_with"; readonly value: "magic-link:" },
    { readonly field: "value"; readonly operator: "contains"; readonly value: string; readonly mode: "insensitive" },
  ];
  readonly sortBy: { readonly field: "identifier"; readonly direction: "asc" };
  readonly limit: number;
  readonly offset: number;
};

export type MagicLinkDeletion = {
  readonly model: "verification";
  readonly where: [{ readonly field: "identifier"; readonly operator: "in"; readonly value: globalThis.Array<string> }];
};

type AuthContext = PromiseLike<{
  readonly adapter: {
    readonly update: (query: OnboardingUpdate) => Promise<object | null>;
    readonly findMany: (query: MagicLinkSearch) => Promise<ReadonlyArray<object>>;
    readonly deleteMany: (query: AuthUserDeletion | MagicLinkDeletion) => Promise<number>;
  };
  readonly internalAdapter: {
    readonly findUserById: (userId: string) => Promise<object | null>;
    readonly findUserByEmail: (email: string) => Promise<{ readonly user: object } | null>;
  };
}>;

export type BetterAuthInstance<R> = {
  readonly api: { readonly getSession: GetSession<R> };
  readonly auth: Effect.Effect<{ readonly $context: AuthContext }, never, R>;
};

class CookieHeaderInvalid extends Schema.TaggedError<CookieHeaderInvalid, { readonly brand: unique symbol }>()(
  "CookieHeaderInvalid",
  {},
) {}

/** A `Headers` error can quote the refused cookie, as Node 26's does, so the cause is dropped. */
export const sessionQueryFor = (cookie: string) =>
  Effect.try({
    try: (): SessionQuery => ({
      headers: new Headers(cookie === "" ? [] : [["cookie", cookie]]),
      query: { disableCookieCache: true, disableRefresh: true },
    }),
    catch: () => CookieHeaderInvalid.make({}),
  });

const decodeActor = Schema.decodeUnknownEffect(
  Schema.Struct({ ...Actor.fields, sessionStartedAt: Schema.optionalKey(Schema.DateTimeUtcFromDate) }),
);

const signInOf = ({ createdAt, impersonatedBy }: FoundSession["session"]) =>
  impersonatedBy === null || impersonatedBy === undefined ? { sessionStartedAt: createdAt } : {};

export const loadActor = Effect.fn("loadActor")(function* <R>(getSession: GetSession<R>, cookie: string) {
  const query = yield* sessionQueryFor(cookie).pipe(Effect.option);

  if (Option.isNone(query)) {
    return null;
  }

  const session = yield* getSession(query.value).pipe(
    Effect.catch((error) =>
      error.statusCode === 401 ? Effect.succeed(null) : Effect.fail(SessionLookupFailed.make({})),
    ),
  );

  if (session === null) {
    return null;
  }

  return yield* decodeActor({
    userId: session.user.id,
    role: session.user.role ?? "",
    status: session.user.status,
    ...signInOf(session.session),
  }).pipe(Effect.mapError(() => SessionLookupFailed.make({})));
});

const decodeOnboardedUser = Schema.decodeUnknownEffect(Schema.Struct({ status: Schema.Literal("onboarded") }));

class AccountUpdateStageFailed extends Schema.TaggedError<
  AccountUpdateStageFailed,
  { readonly brand: unique symbol }
>()("AccountUpdateStageFailed", {
  stage: Schema.Literals(["context", "write", "read", "result"]),
  cause: Schema.Unknown,
}) {}

const reportAccountUpdateFailure = Effect.fnUntraced(function* ({ stage, cause }: AccountUpdateStageFailed) {
  yield* Effect.annotateCurrentSpan({ "auth.operation": "MarkOnboarded", "auth.failure.stage": stage });
  yield* logRedactedCause("Account update failed", cause).pipe(
    Effect.annotateLogs({ operation: "MarkOnboarded", stage }),
  );

  return yield* AccountUpdateFailed.make({});
});

const onboardableStatuses: ReadonlyArray<AccountStatus> = ["created", "onboarded"];

const refuseOnboarding = Effect.fnUntraced(function* (reason: AccountNotOnboardable["reason"]) {
  yield* Effect.annotateCurrentSpan({ "auth.operation": "MarkOnboarded", "auth.refusal": reason });
  yield* Effect.logWarning("Account not onboardable").pipe(Effect.annotateLogs({ operation: "MarkOnboarded", reason }));

  return yield* AccountNotOnboardable.make({ reason });
});

const markOnboarded = Effect.fn("markOnboarded")(
  function* <R>(auth: BetterAuthInstance<R>["auth"], userId: string) {
    const instance = yield* auth;

    const context = yield* Effect.tryPromise({
      try: () => instance.$context,
      catch: (cause) => AccountUpdateStageFailed.make({ stage: "context", cause }),
    });

    const updatedUser = yield* Effect.tryPromise({
      try: () =>
        context.adapter.update({
          model: "user",
          where: [
            { field: "id", value: userId },
            { field: "status", operator: "in", value: [...onboardableStatuses] },
          ],
          update: { status: "onboarded" },
        }),
      catch: (cause) => AccountUpdateStageFailed.make({ stage: "write", cause }),
    });

    if (updatedUser === null) {
      const currentUser = yield* Effect.tryPromise({
        try: () => context.internalAdapter.findUserById(userId),
        catch: (cause) => AccountUpdateStageFailed.make({ stage: "read", cause }),
      });

      return yield* refuseOnboarding(currentUser === null ? "missing-user" : "disallowed-status");
    }

    return yield* decodeOnboardedUser(updatedUser).pipe(
      Effect.mapError((cause) => AccountUpdateStageFailed.make({ stage: "result", cause })),
      Effect.asVoid,
    );
  },
  Effect.catchTag("AccountUpdateStageFailed", reportAccountUpdateFailure),
);

const decodeContactUser = Schema.decodeUnknownEffect(Schema.Struct({ email: EmailAddress }));

class ContactLookupStageFailed extends Schema.TaggedError<
  ContactLookupStageFailed,
  { readonly brand: unique symbol }
>()("ContactLookupStageFailed", {
  stage: Schema.Literals(["context", "read", "result"]),
  cause: Schema.Unknown,
}) {}

const reportContactLookupFailure = Effect.fnUntraced(function* ({ stage, cause }: ContactLookupStageFailed) {
  yield* Effect.annotateCurrentSpan({ "auth.operation": "GetContact", "auth.failure.stage": stage });
  yield* logRedactedCause("Contact lookup failed", cause).pipe(Effect.annotateLogs({ operation: "GetContact", stage }));

  return yield* ContactLookupFailed.make({});
});

const getContact = Effect.fn("getContact")(
  function* <R>(auth: BetterAuthInstance<R>["auth"], userId: string) {
    const instance = yield* auth;

    const context = yield* Effect.tryPromise({
      try: () => instance.$context,
      catch: (cause) => ContactLookupStageFailed.make({ stage: "context", cause }),
    });

    const user = yield* Effect.tryPromise({
      try: () => context.internalAdapter.findUserById(userId),
      catch: (cause) => ContactLookupStageFailed.make({ stage: "read", cause }),
    });

    if (user === null) {
      yield* Effect.logWarning("Contact not found").pipe(Effect.annotateLogs({ operation: "GetContact" }));

      return yield* ContactNotFound.make({});
    }

    const { email } = yield* decodeContactUser(user).pipe(
      Effect.mapError((cause) => ContactLookupStageFailed.make({ stage: "result", cause })),
    );

    return { email: Redacted.make(email) };
  },
  Effect.catchTag("ContactLookupStageFailed", reportContactLookupFailure),
);

class AuthUserDeletionStageFailed extends Schema.TaggedError<
  AuthUserDeletionStageFailed,
  { readonly brand: unique symbol }
>()("AuthUserDeletionStageFailed", {
  stage: Schema.Literals(["context", "read", "result", "links", "delete"]),
  cause: Schema.Unknown,
}) {}

const reportAuthUserDeletionFailure = Effect.fnUntraced(function* ({ stage, cause }: AuthUserDeletionStageFailed) {
  yield* Effect.annotateCurrentSpan({ "auth.operation": "DeleteAuthUser", "auth.failure.stage": stage });
  yield* logRedactedCause("Account deletion failed", cause).pipe(
    Effect.annotateLogs({ operation: "DeleteAuthUser", stage }),
  );

  return yield* AccountUpdateFailed.make({});
});

const refuseDeletion = Effect.fnUntraced(function* () {
  yield* Effect.annotateCurrentSpan({ "auth.operation": "DeleteAuthUser", "auth.refusal": "not-client" });
  yield* Effect.logWarning("Account not deletable").pipe(Effect.annotateLogs({ operation: "DeleteAuthUser" }));

  return yield* AccountNotDeletable.make({});
});

const decodeDeletedUser = Schema.decodeUnknownEffect(
  Schema.Struct({ email: Schema.String, role: Schema.String.pipe(Schema.NullOr, Schema.optional) }),
);

const decodePendingLink = Schema.decodeUnknownOption(
  Schema.Struct({
    identifier: Schema.String,
    value: Schema.fromJsonString(Schema.Struct({ email: Schema.String })),
  }),
);

const magicLinkPageSize = 1000;

/**
 * Better Auth's `contains` finds every value the address is part of, such as `xada@example.com`'s. Its rows are a
 * superset, and the exact comparison is the one magic-link verification makes, which lowercases the stored address.
 */
const pendingMagicLinksOf = (rows: ReadonlyArray<object>, email: string) =>
  Array.getSomes(
    Array.map(rows, (row) =>
      decodePendingLink(row).pipe(
        Option.filter(({ value }) => String.toLowerCase(value.email) === String.toLowerCase(email)),
        Option.map(({ identifier }) => identifier),
      ),
    ),
  );

const deletePendingMagicLinks = Effect.fnUntraced(function* (context: Awaited<AuthContext>, email: string) {
  let kept = 0;

  while (true) {
    const rows = yield* Effect.tryPromise({
      try: () =>
        context.adapter.findMany({
          model: "verification",
          where: [
            { field: "identifier", operator: "starts_with", value: "magic-link:" },
            { field: "value", operator: "contains", value: email, mode: "insensitive" },
          ],
          sortBy: { field: "identifier", direction: "asc" },
          limit: magicLinkPageSize,
          offset: kept,
        }),
      catch: (cause) => AuthUserDeletionStageFailed.make({ stage: "links", cause }),
    });

    const identifiers = pendingMagicLinksOf(rows, email);

    if (Array.isArrayNonEmpty(identifiers)) {
      yield* Effect.tryPromise({
        try: () =>
          context.adapter.deleteMany({
            model: "verification",
            where: [{ field: "identifier", operator: "in", value: identifiers }],
          }),
        catch: (cause) => AuthUserDeletionStageFailed.make({ stage: "links", cause }),
      });
    }

    if (rows.length < magicLinkPageSize) {
      return;
    }

    kept += rows.length - identifiers.length;
  }
});

const deleteAuthUser = Effect.fn("deleteAuthUser")(
  function* <R>(auth: BetterAuthInstance<R>["auth"], userId: string) {
    const instance = yield* auth;

    const context = yield* Effect.tryPromise({
      try: () => instance.$context,
      catch: (cause) => AuthUserDeletionStageFailed.make({ stage: "context", cause }),
    });

    const readUser = Effect.tryPromise({
      try: () => context.internalAdapter.findUserById(userId),
      catch: (cause) => AuthUserDeletionStageFailed.make({ stage: "read", cause }),
    });

    const found = yield* readUser;

    if (found === null) {
      return AccountDeleted.make({});
    }

    const { email, role } = yield* decodeDeletedUser(found).pipe(
      Effect.mapError((cause) => AuthUserDeletionStageFailed.make({ stage: "result", cause })),
    );

    if (role !== "client") {
      return yield* refuseDeletion();
    }

    yield* deletePendingMagicLinks(context, email);

    const deletedRows = yield* Effect.tryPromise({
      try: () =>
        context.adapter.deleteMany({
          model: "user",
          where: [
            { field: "id", value: userId },
            { field: "role", value: "client" },
          ],
        }),
      catch: (cause) => AuthUserDeletionStageFailed.make({ stage: "delete", cause }),
    });

    if (deletedRows > 0) {
      yield* Effect.logInfo("Account deleted").pipe(Effect.annotateLogs({ operation: "DeleteAuthUser" }));

      return AccountDeleted.make({});
    }

    const remainingUser = yield* readUser;

    if (remainingUser !== null) {
      return yield* refuseDeletion();
    }

    return AccountDeleted.make({});
  },
  Effect.catchTag("AuthUserDeletionStageFailed", reportAuthUserDeletionFailure),
);

const decodeDescribedUser = Schema.decodeUnknownEffect(
  Schema.Struct({ id: Schema.NonEmptyString, role: Schema.String.pipe(Schema.NullOr, Schema.optional) }),
);

class AuthUserLookupStageFailed extends Schema.TaggedError<
  AuthUserLookupStageFailed,
  { readonly brand: unique symbol }
>()("AuthUserLookupStageFailed", {
  stage: Schema.Literals(["context", "read", "result"]),
  cause: Schema.Unknown,
}) {}

const reportAuthUserLookupFailure = Effect.fnUntraced(function* ({ stage, cause }: AuthUserLookupStageFailed) {
  yield* Effect.annotateCurrentSpan({ "auth.operation": "DescribeAuthUser", "auth.failure.stage": stage });
  yield* logRedactedCause("Auth user lookup failed", cause).pipe(
    Effect.annotateLogs({ operation: "DescribeAuthUser", stage }),
  );

  return yield* AuthUserLookupFailed.make({});
});

const describeAuthUser = Effect.fn("describeAuthUser")(
  function* <R>(auth: BetterAuthInstance<R>["auth"], target: AuthUserTarget) {
    const instance = yield* auth;

    const context = yield* Effect.tryPromise({
      try: () => instance.$context,
      catch: (cause) => AuthUserLookupStageFailed.make({ stage: "context", cause }),
    });

    const found = yield* Effect.tryPromise({
      try: () =>
        AuthUserTarget.match(target, {
          UserId: ({ userId }) => context.internalAdapter.findUserById(userId),
          Email: ({ email }) =>
            context.internalAdapter.findUserByEmail(Redacted.value(email)).then((byEmail) => byEmail?.user ?? null),
        }),
      catch: (cause) => AuthUserLookupStageFailed.make({ stage: "read", cause }),
    });

    if (found === null) {
      return yield* AuthUserMissing.make({});
    }

    const { id, role } = yield* decodeDescribedUser(found).pipe(
      Effect.mapError((cause) => AuthUserLookupStageFailed.make({ stage: "result", cause })),
    );

    return { userId: id, kind: role === "client" ? ("client" as const) : ("not-client" as const) };
  },
  Effect.catchTag("AuthUserLookupStageFailed", reportAuthUserLookupFailure),
);

type KeyedOperation = "MarkOnboarded" | "GetContact" | "DeleteAuthUser" | "DescribeAuthUser";

// Untraced, so the refusal annotations stay on the RPC server span.
const refuseAccountWriteKey = Effect.fnUntraced(function* (
  operation: KeyedOperation,
  reason: "unconfigured" | "mismatch",
) {
  yield* Effect.annotateCurrentSpan({ "auth.operation": operation, "auth.refusal": reason });
  yield* Effect.logWarning("Account write refused").pipe(Effect.annotateLogs({ operation, reason }));

  return yield* AccountWriteRefused.make({});
});

const authorizeAccountWriteKey = (
  operation: KeyedOperation,
  expectedKey: Option.Option<Redacted.Redacted>,
  presentedKey: Redacted.Redacted,
) =>
  Option.match(expectedKey, {
    onNone: () => refuseAccountWriteKey(operation, "unconfigured"),
    onSome: (key) =>
      Effect.flatMap(accountWriteKeysMatch(key, presentedKey), (keysMatch) =>
        keysMatch ? Effect.void : refuseAccountWriteKey(operation, "mismatch"),
      ),
  });

export const serveAuthRpcs = <R, RBackoffice = never>(
  betterAuth: BetterAuthInstance<R>,
  accountWriteKey: Option.Option<Redacted.Redacted>,
  backoffice: BackofficeHandlers<RBackoffice> = backofficeUnavailable,
) =>
  Effect.flatMap(
    AuthWorkerRpcs.toHandlers({
      GetActor: ({ cookie }) => loadActor(betterAuth.api.getSession, cookie),
      MarkOnboarded: ({ userId, accountWriteKey: presentedKey }) =>
        authorizeAccountWriteKey("MarkOnboarded", accountWriteKey, presentedKey).pipe(
          Effect.andThen(markOnboarded(betterAuth.auth, userId)),
        ),
      GetContact: ({ userId, accountWriteKey: presentedKey }) =>
        authorizeAccountWriteKey("GetContact", accountWriteKey, presentedKey).pipe(
          Effect.andThen(getContact(betterAuth.auth, userId)),
        ),
      DeleteAuthUser: ({ userId, accountWriteKey: presentedKey }) =>
        authorizeAccountWriteKey("DeleteAuthUser", accountWriteKey, presentedKey).pipe(
          Effect.andThen(deleteAuthUser(betterAuth.auth, userId)),
        ),
      DescribeAuthUser: ({ target, accountWriteKey: presentedKey }) =>
        authorizeAccountWriteKey("DescribeAuthUser", accountWriteKey, presentedKey).pipe(
          Effect.andThen(describeAuthUser(betterAuth.auth, target)),
        ),
      GetBackofficeIdentity: backoffice.getIdentity,
      CreateEmployeeAccount: backoffice.createEmployeeAccount,
    }),
    (handlers) => makeCloudflareNativeRpcHandler(AuthWorkerRpcs).pipe(Effect.provideContext(handlers)),
  );
