import { type BetterAuthOptions, type Where, getOrigin } from "better-auth";
import { APIError, createAuthMiddleware, getAuthoritativeSessionFromCtx } from "better-auth/api";
import { admin, magicLink } from "better-auth/plugins";
import { adminAc, userAc } from "better-auth/plugins/admin/access";
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import type { AuthLogger } from "./AuthLogger.ts";
import { AccountStatus } from "./Identity.ts";
import { emailVerificationLinkLifetime, passwordResetLinkLifetime } from "./LinkLifetimes.ts";

export type AuthMail = {
  readonly sendMagicLink: (input: { readonly email: string; readonly url: string }) => Promise<void>;
  readonly sendVerificationEmail: (input: { readonly email: string; readonly url: string }) => Promise<void>;
  readonly sendPasswordReset: (input: { readonly email: string; readonly url: string }) => Promise<void>;
};

/** Better Auth's own answer to a reset request (`better-auth/dist/api/routes/password.mjs:68-71`, `:87-90` at 1.7.10). */
const resetRequestAnswer = {
  status: true,
  message: "If this email exists in our system, check your email for the reset link",
};

/** Better Auth stores a reset link as `reset-password:<token>`, valued with its user id (`password.mjs:75-79`). */
const resetIdentifierPrefix = "reset-password:";

/** A reset link Better Auth handed over with no origin to build the www-app's page on. */
export class ResetLinkWithoutOrigin extends Schema.TaggedError<
  ResetLinkWithoutOrigin,
  { readonly brand: unique symbol }
>()("ResetLinkWithoutOrigin", {}) {}

/**
 * Mails the www-app page that reads a reset link, with its token in the query rather than the path, so the request
 * redaction both Workers apply removes it (`RedactedQueryNames`). Built on the origin of the URL Better Auth hands
 * over, which carries the host the request came through (`password.mjs:81`). A URL with no origin fails the send
 * rather than mail a link that opens nothing; Better Auth logs the failed background task, which the redacting logger
 * names by the error's tag.
 */
const mailResetPage = (
  mail: AuthMail,
  { email, url, token }: { readonly email: string; readonly url: string; readonly token: string },
) => {
  const origin = getOrigin(url);

  return origin === null
    ? Promise.reject(ResetLinkWithoutOrigin.make({}))
    : mail.sendPasswordReset({ email, url: `${origin}/reset-password?token=${encodeURIComponent(token)}` });
};

const authRoles = { client: userAc, superadmin: adminAc };

const isAdminUserWrite = (path: string | undefined) => path === "/admin/create-user" || path === "/admin/update-user";

const hasPassword = (accounts: ReadonlyArray<{ readonly providerId: string }>) =>
  Array.some(accounts, ({ providerId }) => providerId === "credential");

const decodeToken = Schema.decodeUnknownOption(Schema.Struct({ token: Schema.NonEmptyString }));

/** The two fields Better Auth's `/change-password` body requires (`update-user.mjs:80-92`). */
const decodePasswordChange = Schema.decodeUnknownOption(
  Schema.Struct({ currentPassword: Schema.String, newPassword: Schema.String }),
);

/** Every reset link of one user, in one `deleteMany`, as `DeleteAuthUser` deletes magic links. */
const resetRowsOf = (userId: string): globalThis.Array<Where> => [
  { field: "value", value: userId },
  { field: "identifier", operator: "starts_with", value: resetIdentifierPrefix },
];

// oxlint-disable-next-line effecttsgo/async-function -- Better Auth's createAuthMiddleware takes an async hook, and the rejection must be a thrown APIError
const guardAuthWrites = createAuthMiddleware(async (ctx) => {
  if (
    isAdminUserWrite(ctx.path) &&
    Predicate.hasProperty(ctx.body, "data") &&
    Predicate.hasProperty(ctx.body.data, "status")
  ) {
    throw APIError.from("BAD_REQUEST", { code: "FIELD_NOT_ALLOWED", message: "status is not allowed to be set" });
  }

  if (ctx.path === "/change-password") {
    // The same session read Better Auth's own middleware makes (`session.mjs:284-288`). That read answers a failed
    // lookup as no session (`:248-266`), so the hook refuses as the middleware does (`:303-309`) rather than let the
    // middleware's second read run the change past a hook that deleted nothing.
    const session = await getAuthoritativeSessionFromCtx(ctx);

    if (session === null) {
      throw APIError.from("UNAUTHORIZED", { message: "Unauthorized", code: "UNAUTHORIZED" });
    }

    const change = decodePasswordChange(ctx.body);

    // The user's reset links end only for a caller who proves the current password, with the account read and verify
    // Better Auth's endpoint makes (`update-user.mjs:166-172`), so a session cookie alone ends none. They end before
    // Better Auth changes anything (`:173-180`), so a failed delete refuses the change whole. Any refusal, a wrong
    // password included, is still the endpoint's own answer.
    if (Option.isSome(change)) {
      const account = await ctx.context.internalAdapter.findCredentialAccount(session.user.id);
      const hash = account?.password;

      const proven =
        Predicate.isString(hash) &&
        (await ctx.context.password.verify({ hash, password: change.value.currentPassword }));

      if (proven) {
        await ctx.context.adapter.deleteMany({ model: "verification", where: resetRowsOf(session.user.id) });
      }
    }

    // The client's flag is ignored: a changed password always ends every other session.
    return Predicate.isObject(ctx.body)
      ? { context: { body: { ...ctx.body, revokeOtherSessions: true } } }
      : { context: {} };
  }

  if (ctx.path === "/request-password-reset" && Predicate.hasProperty(ctx.body, "email")) {
    const { email } = ctx.body;

    const found = Predicate.isString(email)
      ? await ctx.context.internalAdapter.findUserByEmail(email, { includeAccounts: true })
      : null;

    // A passwordless account, such as an employee's or a magic-link sign-up, gets no mail and no password. It answers
    // as an unknown address does, after the same dummy read Better Auth makes for one (`password.mjs:66`), so the
    // answer tells no one which kind of account an address holds.
    if (found !== null && !hasPassword(found.accounts)) {
      await ctx.context.internalAdapter.findVerificationValue("dummy-verification-token");

      return resetRequestAnswer;
    }
  }

  // A live link ends the user's other links before Better Auth spends it (`password.mjs:149-162`), so after the reset
  // no earlier link works. A token that names no live link deletes nothing.
  if (ctx.path === "/reset-password") {
    // Better Auth reads the token from the body first, then the query (`password.mjs:149`).
    const token = Option.orElse(decodeToken(ctx.body), () => decodeToken(ctx.query));

    const presented = Option.isSome(token)
      ? await ctx.context.internalAdapter.findVerificationValue(`${resetIdentifierPrefix}${token.value.token}`)
      : null;

    if (presented !== null && DateTime.isFutureUnsafe(DateTime.makeUnsafe(presented.expiresAt))) {
      await ctx.context.adapter.deleteMany({
        model: "verification",
        where: [...resetRowsOf(presented.value), { field: "id", operator: "ne", value: presented.id }],
      });
    }
  }

  return { context: {} };
});

export const makeAuthOptions = ({ mail, logger }: { readonly mail: AuthMail; readonly logger: AuthLogger }) =>
  ({
    basePath: "/api/auth",
    user: {
      additionalFields: {
        status: { type: [...AccountStatus.literals], defaultValue: "created", input: false },
      },
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      resetPasswordTokenExpiresIn: Duration.toSeconds(passwordResetLinkLifetime),
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: ({ user, url, token }) => mailResetPage(mail, { email: user.email, url, token }),
    },
    emailVerification: {
      expiresIn: Duration.toSeconds(emailVerificationLinkLifetime),
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: ({ user, url }) => mail.sendVerificationEmail({ email: user.email, url }),
    },
    plugins: [
      magicLink({ sendMagicLink: ({ email, url }) => mail.sendMagicLink({ email, url }) }),
      admin({ defaultRole: "client", adminRoles: ["superadmin"], roles: authRoles }),
    ],
    hooks: { before: guardAuthWrites },
    logger,
    onAPIError: { throw: true },
    advanced: { database: { joins: true } },
  }) satisfies BetterAuthOptions;
