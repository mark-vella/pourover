import * as Function from "effect/Function";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as String from "effect/String";

import { EmailAddress } from "@pourover/mail";

/** No usable Access assertion, or no current session. */
export class BackofficeUnauthorized extends Schema.TaggedError<
  BackofficeUnauthorized,
  { readonly brand: unique symbol }
>()("BackofficeUnauthorized", {}, { httpApiStatus: 401 }) {}

/** Both credentials are valid, but they do not name the configured owner's superadmin account. */
export class BackofficeForbidden extends Schema.TaggedError<BackofficeForbidden, { readonly brand: unique symbol }>()(
  "BackofficeForbidden",
  {},
  { httpApiStatus: 403 },
) {}

/** The backoffice is unconfigured, or the Access keys or the session store could not be read. */
export class BackofficeUnavailable extends Schema.TaggedError<
  BackofficeUnavailable,
  { readonly brand: unique symbol }
>()("BackofficeUnavailable", {}, { httpApiStatus: 503 }) {}

const BackofficeCredentials = {
  accessAssertion: Schema.Redacted(Schema.String.check(Schema.isMaxLength(32 * 1024))),
  cookie: Schema.Redacted(Schema.String.check(Schema.isMaxLength(16 * 1024))),
};

export const BackofficeIdentity = Schema.Struct({ userId: Schema.NonEmptyString, email: Schema.NonEmptyString });

export type BackofficeIdentity = typeof BackofficeIdentity.Type;

const GetBackofficeIdentity = Rpc.make("GetBackofficeIdentity", {
  payload: BackofficeCredentials,
  success: BackofficeIdentity,
  error: Schema.Union([BackofficeUnauthorized, BackofficeForbidden, BackofficeUnavailable]),
});

export const normalizeEmail = (email: string): string => Function.pipe(email, String.trim, String.toLowerCase);

/** Trimmed and lowercased with no provider alias rules, then checked as an address. */
export const NormalizedEmail = Schema.String.pipe(
  Schema.decodeTo(EmailAddress, SchemaTransformation.transform({ decode: normalizeEmail, encode: (email) => email })),
);

export const EmployeeName = Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxCodePoints(64));

export const EmployeeEmail = NormalizedEmail.check(Schema.isMaxLength(254));

/** An account already uses this email, whoever created it. Nothing was written. */
export class EmployeeAlreadyExists extends Schema.TaggedError<
  EmployeeAlreadyExists,
  { readonly brand: unique symbol }
>()("EmployeeAlreadyExists", { userId: Schema.NonEmptyString }, { httpApiStatus: 409 }) {}

/** Better Auth refused the email. Nothing was written. */
export class EmployeeInputInvalid extends Schema.TaggedError<EmployeeInputInvalid, { readonly brand: unique symbol }>()(
  "EmployeeInputInvalid",
  {},
  { httpApiStatus: 400 },
) {}

/** The account store could not complete the request. The account may or may not exist. */
export class EmployeeCreationUnavailable extends Schema.TaggedError<
  EmployeeCreationUnavailable,
  { readonly brand: unique symbol }
>()("EmployeeCreationUnavailable", {}, { httpApiStatus: 503 }) {}

/** A new passwordless client identity: unverified, not onboarded, and with no backoffice access. */
export const EmployeeAccount = Schema.Struct({
  userId: Schema.NonEmptyString,
  name: Schema.String,
  email: NormalizedEmail,
  role: Schema.Literal("client"),
  emailVerified: Schema.Literal(false),
  status: Schema.Literal("created"),
});

export type EmployeeAccount = typeof EmployeeAccount.Type;

const CreateEmployeeAccount = Rpc.make("CreateEmployeeAccount", {
  payload: { ...BackofficeCredentials, name: EmployeeName, email: EmployeeEmail },
  success: EmployeeAccount,
  error: Schema.Union([
    BackofficeUnauthorized,
    BackofficeForbidden,
    BackofficeUnavailable,
    EmployeeAlreadyExists,
    EmployeeInputInvalid,
    EmployeeCreationUnavailable,
  ]),
}).annotate(Rpc.ParseOptions, { onExcessProperty: "error" });

/** The backoffice gateway's group. */
export const BackofficeRpcs = RpcGroup.make(GetBackofficeIdentity, CreateEmployeeAccount);
