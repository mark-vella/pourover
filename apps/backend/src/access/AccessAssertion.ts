import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { createLocalJWKSet, decodeProtectedHeader, errors, jwtVerify } from "jose";

import { NormalizedEmail } from "@pourover/auth/BackofficeRpcs";

const MAX_ASSERTION_LENGTH = 16 * 1024;

const MAX_KEY_SET_BYTES = 64 * 1024;

const VERIFY_DEADLINE = "3 seconds";

class AccessAssertionInvalid extends Schema.TaggedError<AccessAssertionInvalid, { readonly brand: unique symbol }>()(
  "AccessAssertionInvalid",
  {
    reason: Schema.Literals(["oversized", "malformed", "header", "no-matching-key", "signature", "claims"]),
  },
) {}

class AccessKeysUnavailable extends Schema.TaggedError<AccessKeysUnavailable, { readonly brand: unique symbol }>()(
  "AccessKeysUnavailable",
  {
    reason: Schema.Literals(["fetch", "status", "redirect", "oversized", "body", "key-set", "timeout"]),
  },
) {}

const invalid = (reason: AccessAssertionInvalid["reason"]) => AccessAssertionInvalid.make({ reason });

const unavailable = (reason: AccessKeysUnavailable["reason"]) => AccessKeysUnavailable.make({ reason });

/**
 * `https://` and a Zero Trust team domain, `<team>.cloudflareaccess.com` as Alchemy's `Access.Organization` documents
 * its `authDomain`.
 */
export const AccessIssuer = Schema.String.check(
  Schema.isPattern(/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/u),
);

/** An Access application's `aud`, which Alchemy's `Access.Application` types only as a string. */
export const AccessAudience = Schema.String.check(Schema.isPattern(/^\S{1,256}$/u));

export type AccessApplication = {
  readonly issuer: typeof AccessIssuer.Type;
  readonly audience: typeof AccessAudience.Type;
};

type VerifiedAccessIdentity = {
  readonly subject: string;
  readonly email: string;
};

export type AccessCertificatesService = {
  /**
   * Answers a `GET` of the application's fixed key endpoint. `signal` aborts if the verifier's call is interrupted
   * or passes its deadline while this fetch is pending; the implementation hands it to the fetch it starts.
   */
  readonly fetch: (input: { readonly request: Request; readonly signal: AbortSignal }) => Promise<Response>;
};

export class AccessCertificates extends Context.Service<AccessCertificates, AccessCertificatesService>()(
  "@pourover/backend/access/AccessAssertion/AccessCertificates",
  {
    // oxlint-disable-next-line effecttsgo/global-fetch -- AccessCertificates is the one adapter that wraps the platform fetch for the Access certificate endpoint; tests replace it.
    make: Effect.succeed({ fetch: ({ request, signal }) => globalThis.fetch(request, { signal }) }),
  },
) {
  static readonly layer = Layer.effect(this, this.make);
}

const CompactJws = /^[\w-]+\.[\w-]+\.[\w-]+$/u;

const decodeHeader = Schema.decodeUnknownEffect(
  Schema.Struct({
    alg: Schema.Literal("RS256"),
    kid: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
    crit: Schema.optionalKey(Schema.Never),
    jku: Schema.optionalKey(Schema.Never),
    jwk: Schema.optionalKey(Schema.Never),
    x5u: Schema.optionalKey(Schema.Never),
    x5c: Schema.optionalKey(Schema.Never),
  }),
);

const decodeKeySet = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      keys: Schema.Array(
        Schema.StructWithRest(
          Schema.Struct({
            kty: Schema.String,
            kid: Schema.optionalKey(Schema.String),
            alg: Schema.optionalKey(Schema.String),
            use: Schema.optionalKey(Schema.String),
            key_ops: Schema.optionalKey(Schema.Array(Schema.String).check(Schema.isUnique()).pipe(Schema.mutable)),
            ext: Schema.optionalKey(Schema.Boolean),
            n: Schema.optionalKey(Schema.String),
            e: Schema.optionalKey(Schema.String),
          }),
          [Schema.Record(Schema.String, Schema.Unknown)],
        ),
      ),
    }),
  ),
);

const decodeClaims = Schema.decodeUnknownEffect(
  Schema.Struct({
    sub: Schema.NonEmptyString,
    email: NormalizedEmail,
    type: Schema.Literal("app"),
    iat: Schema.Finite,
    nbf: Schema.Finite,
    exp: Schema.Finite,
  }),
);

const cancelWithoutWaiting = (cancel: () => Promise<void>) =>
  Effect.sync(() => {
    cancel().catch(() => undefined);
  });

const readBody = (body: ReadableStream<Uint8Array>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => body.getReader()),
    (reader) =>
      Effect.gen(function* () {
        const decoder = new TextDecoder("utf-8", { fatal: true });
        const chunks: globalThis.Array<string> = [];
        let size = 0;

        while (true) {
          const chunk = yield* Effect.tryPromise({ try: () => reader.read(), catch: () => unavailable("body") });

          if (chunk.done) {
            const rest = yield* Effect.try({ try: () => decoder.decode(), catch: () => unavailable("body") });

            chunks.push(rest);

            break;
          }

          size += chunk.value.byteLength;

          if (size > MAX_KEY_SET_BYTES) {
            return yield* unavailable("oversized");
          }

          const text = yield* Effect.try({
            try: () => decoder.decode(chunk.value, { stream: true }),
            catch: () => unavailable("body"),
          });

          chunks.push(text);
        }

        return Array.join(chunks, "");
      }),
    (reader) => cancelWithoutWaiting(() => reader.cancel()),
  );

const discardBody = ({ body }: Response) => (body === null ? Effect.void : cancelWithoutWaiting(() => body.cancel()));

const fetchKeySet = Effect.fnUntraced(function* (certificates: AccessCertificatesService, issuer: string) {
  const response = yield* Effect.tryPromise({
    try: (signal) =>
      certificates.fetch({
        request: new Request(`${issuer}/cdn-cgi/access/certs`, {
          headers: [["accept", "application/json"]],
          redirect: "manual",
        }),
        signal,
      }),
    catch: () => unavailable("fetch"),
  });

  if (response.status !== 200 || response.body === null) {
    yield* discardBody(response);

    return yield* unavailable(response.status >= 300 && response.status < 400 ? "redirect" : "status");
  }

  const text = yield* readBody(response.body);

  return yield* decodeKeySet(text).pipe(Effect.mapError(() => unavailable("key-set")));
});

const keyFailureCodes: ReadonlySet<string> = new Set([
  "ERR_JWKS_INVALID",
  "ERR_JWKS_MULTIPLE_MATCHING_KEYS",
  "ERR_JWK_INVALID",
  "ERR_JOSE_NOT_SUPPORTED",
]);

const classifyVerifyFailure = (cause: unknown): AccessAssertionInvalid | AccessKeysUnavailable => {
  if (!(cause instanceof errors.JOSEError)) {
    return unavailable("key-set");
  }

  if (keyFailureCodes.has(cause.code)) {
    return unavailable("key-set");
  }

  switch (cause.code) {
    case "ERR_JWKS_NO_MATCHING_KEY":
      return invalid("no-matching-key");
    case "ERR_JWS_SIGNATURE_VERIFICATION_FAILED":
      return invalid("signature");
    case "ERR_JWT_EXPIRED":
    case "ERR_JWT_CLAIM_VALIDATION_FAILED":
      return invalid("claims");
    default:
      return invalid("malformed");
  }
};

export type AccessAssertionService = {
  /**
   * Fetches current keys and verifies this assertion. The resolver and verification state belong to this call and
   * are never reused by later requests.
   */
  readonly verify: (input: {
    readonly application: AccessApplication;
    readonly assertion: Redacted.Redacted;
  }) => Effect.Effect<VerifiedAccessIdentity, AccessAssertionInvalid | AccessKeysUnavailable>;
};

export class AccessAssertion extends Context.Service<AccessAssertion, AccessAssertionService>()(
  "@pourover/backend/access/AccessAssertion",
  {
    make: Effect.gen(function* () {
      const certificates = yield* AccessCertificates;

      const verify = Effect.fn("AccessAssertion.verify")(
        function* ({
          application,
          assertion,
        }: {
          readonly application: AccessApplication;
          readonly assertion: Redacted.Redacted;
        }) {
          const token = Redacted.value(assertion);

          if (token.length > MAX_ASSERTION_LENGTH) {
            return yield* invalid("oversized");
          }

          if (!CompactJws.test(token)) {
            return yield* invalid("malformed");
          }

          const header = yield* Effect.try({
            try: () => decodeProtectedHeader(token),
            catch: () => invalid("malformed"),
          });

          yield* decodeHeader(header).pipe(Effect.mapError(() => invalid("header")));

          const keySet = yield* fetchKeySet(certificates, application.issuer);

          const keys = yield* Effect.try({
            try: () => createLocalJWKSet({ keys: [...keySet.keys] }),
            catch: () => unavailable("key-set"),
          });

          const now = yield* DateTime.now;

          const { payload } = yield* Effect.tryPromise({
            try: () =>
              jwtVerify(token, keys, {
                algorithms: ["RS256"],
                issuer: application.issuer,
                audience: application.audience,
                requiredClaims: ["exp", "nbf", "iat", "sub", "email", "type"],
                clockTolerance: 0,
                currentDate: DateTime.toDate(now),
              }),
            catch: classifyVerifyFailure,
          });

          const claims = yield* decodeClaims(payload).pipe(Effect.mapError(() => invalid("claims")));

          if (claims.iat * 1000 > DateTime.toEpochMillis(now)) {
            return yield* invalid("claims");
          }

          return { subject: claims.sub, email: claims.email } satisfies VerifiedAccessIdentity;
        },
        Effect.timeoutOrElse({ duration: VERIFY_DEADLINE, orElse: () => Effect.fail(unavailable("timeout")) }),
      );

      return { verify };
    }),
  },
) {
  static readonly layer = Layer.effect(this, this.make);
}
