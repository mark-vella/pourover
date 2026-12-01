import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import { type JWTHeaderParameters, SignJWT, type SignOptions, exportJWK, generateKeyPair } from "jose";

import { assert, describe, it } from "@effect/vitest";

import {
  AccessAssertion,
  type AccessAssertionService,
  AccessCertificates,
} from "../../../src/access/AccessAssertion.ts";
import type { BackofficeAccess } from "../../../src/access/BackofficeAccess.ts";
import { type SessionQuery, serveAuthRpcs } from "../../../src/auth/Session.ts";
import { admitBackofficeOwner } from "../../../src/backoffice/auth/BackofficeAdmission.ts";
import type { BackofficeCredentials } from "../../../src/backoffice/BackofficeCredentials.ts";
import { withLogLines } from "../../support/withLogLines.ts";

const access: BackofficeAccess = {
  ownerEmail: "owner@example.test",
  application: { issuer: "https://pourover-test.cloudflareaccess.com", audience: String.repeat(64)("a") },
};

const sentinel = "pourover-cookie-sentinel";

const validCookie = `better-auth.session_token=${sentinel}.sig`;

const malformedCookies = {
  "CR LF": `better-auth.session_token=${sentinel}\r\nx-injected: 1`,
  NUL: `better-auth.session_token=${sentinel}\u0000x`,
  "non-ByteString": `better-auth.session_token=${sentinel}☃`,
};

// The test clock starts at the epoch, so this session is current.
const ownerSession = {
  user: { id: "user_owner", email: "owner@example.test", emailVerified: true, role: "superadmin", banned: false },
  session: { expiresAt: DateTime.toDate(DateTime.makeUnsafe(3_600_000)), impersonatedBy: null },
};

const signedOwner: AccessAssertionService = {
  verify: () => Effect.succeed({ subject: "access-owner", email: "owner@example.test" }),
};

const unauthorized =
  '[{"_tag":"Exit","requestId":"1","exit":{"_tag":"Failure","cause":[{"_tag":"Fail","error":{"_tag":"BackofficeUnauthorized"}}]}}]';

const admitted =
  '[{"_tag":"Exit","requestId":"1","exit":{"_tag":"Success","value":{"userId":"user_owner","email":"owner@example.test"}}}]';

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const callIdentity = Effect.fnUntraced(function* (
  verifier: AccessAssertionService,
  credentials: BackofficeCredentials,
) {
  const queries: globalThis.Array<SessionQuery> = [];

  const getSession = (query: SessionQuery) =>
    Effect.sync(() => {
      queries.push(query);

      return ownerSession;
    });

  const call = yield* serveAuthRpcs(
    {
      api: { getSession: () => Effect.die("GetBackofficeIdentity reads the full session") },
      auth: Effect.die("GetBackofficeIdentity never opens the Better Auth instance"),
    },
    Option.none(),
    {
      getIdentity: (presented) =>
        admitBackofficeOwner(verifier, Option.some(access), getSession, "GetBackofficeIdentity", presented),
      createEmployeeAccount: () => Effect.die("GetBackofficeIdentity creates no account"),
    },
  );

  const { result, lines } = yield* withLogLines(
    call({
      // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- this message is built by hand on purpose: a binding holder needs no typed client to send it.
      _tag: "Request",
      id: "1",
      tag: "GetBackofficeIdentity",
      headers: [],
      payload: {
        accessAssertion: Redacted.value(credentials.accessAssertion),
        cookie: Redacted.value(credentials.cookie),
      },
    }),
  );

  const encoded = yield* encodeJson(result).pipe(Effect.orDie);

  return { encoded, lines, sessionReads: queries.length };
});

describe("GetBackofficeIdentity over the native transport", () => {
  it.effect("refuses a cookie no HTTP header can carry, without reading the session or echoing it", () =>
    Effect.gen(function* () {
      const assertion = Redacted.make("synthetic-assertion");

      const valid = yield* callIdentity(signedOwner, {
        accessAssertion: assertion,
        cookie: Redacted.make(validCookie),
      });

      const malformed = yield* Effect.forEach(
        Record.toEntries(malformedCookies),
        ([name, cookie]) =>
          callIdentity(signedOwner, { accessAssertion: assertion, cookie: Redacted.make(cookie) }).pipe(
            Effect.map((answer) => ({
              name,
              encoded: answer.encoded,
              sessionReads: answer.sessionReads,
              lines: answer.lines,
              leaked:
                String.includes(sentinel)(answer.encoded) ||
                Function.pipe(answer.lines, Array.join("\n"), String.includes(sentinel)),
            })),
          ),
        { concurrency: 1 },
      );

      assert.deepStrictEqual(
        { valid: [valid.encoded, valid.sessionReads], malformed },
        {
          valid: [admitted, 1],
          malformed: Array.map(Record.keys(malformedCookies), (name) => ({
            name,
            encoded: unauthorized,
            sessionReads: 0,
            lines: ['level=WARN message="Backoffice admission refused" operation=GetBackofficeIdentity reason=cookie'],
            leaked: false,
          })),
        },
      );
    }),
  );
});

type Signer = { readonly privateKey: CryptoKey; readonly jwk: object };

const makeSigner = Effect.gen(function* () {
  const { publicKey, privateKey } = yield* Effect.promise(() => generateKeyPair("RS256", { extractable: true }));
  const jwk = yield* Effect.promise(() => exportJWK(publicKey));

  return { privateKey, jwk: { ...jwk, kid: "k1", alg: "RS256", use: "sig" } } satisfies Signer;
});

const signOwner = (signer: Signer, header: Partial<JWTHeaderParameters> = {}, options: SignOptions = {}) =>
  Effect.promise(() =>
    new SignJWT({
      iss: access.application.issuer,
      aud: [access.application.audience],
      sub: "access-owner",
      email: "owner@example.test",
      type: "app",
      iat: 0,
      nbf: 0,
      exp: 600,
    })
      .setProtectedHeader({ alg: "RS256", kid: "k1", typ: "JWT", ...header })
      .sign(signer.privateKey, options)
      .then(Redacted.make),
  );

describe("GetBackofficeIdentity with the real Access verifier", () => {
  it.effect("refuses unusable key material at the native destination", () =>
    Effect.gen(function* () {
      const signer = yield* makeSigner;
      const served = { restrictions: {} };

      const certificates = Layer.succeed(AccessCertificates, {
        fetch: () =>
          Promise.resolve(
            // oxlint-disable-next-line effecttsgo/global-json -- AccessCertificates.fetch is a fetch fake that must return a Promise<Response>, so the body is built synchronously
            new Response(JSON.stringify({ keys: [{ ...signer.jwk, ...served.restrictions }] }), { status: 200 }),
          ),
      });

      const verifier = yield* AccessAssertion.pipe(
        // oxlint-disable-next-line effecttsgo/strict-effect-provide -- this case is its own entry point with its own fake key endpoint.
        Effect.provide(AccessAssertion.layer.pipe(Layer.provide(certificates))),
      );

      const token = yield* signOwner(signer);
      const cookie = Redacted.make(validCookie);
      const privateJwk = yield* Effect.promise(() => exportJWK(signer.privateKey));

      const metadata = {
        unrestricted: {},
        "unrelated metadata": { pourover: { extension: true } },
        "complete private RSA": privateJwk,
        "private discriminator": { d: "invalid" },
        "alternate private discriminator": { priv: "invalid" },
        "verify extractable": { key_ops: ["verify"], ext: true },
        "verify nonextractable": { key_ops: ["verify"], ext: false },
        "sign only": { key_ops: ["sign"] },
        "no operations": { key_ops: [] },
        "malformed operations": { key_ops: "verify" },
        "nonstring operation": { key_ops: ["verify", 1] },
        "duplicate operations": { key_ops: ["verify", "verify"] },
        "malformed extractability": { ext: "invalid" },
      };

      const results = yield* Effect.forEach(
        Record.toEntries(metadata),
        ([name, restrictions]) =>
          Effect.gen(function* () {
            served.restrictions = restrictions;
            const answer = yield* callIdentity(verifier, { accessAssertion: token, cookie });

            return [name, { encoded: answer.encoded, sessionReads: answer.sessionReads }] as const;
          }),
        { concurrency: 1 },
      );

      const unavailable =
        '[{"_tag":"Exit","requestId":"1","exit":{"_tag":"Failure","cause":[{"_tag":"Fail","error":{"_tag":"BackofficeUnavailable"}}]}}]';

      assert.deepStrictEqual(Record.fromEntries(results), {
        unrestricted: { encoded: admitted, sessionReads: 1 },
        "unrelated metadata": { encoded: admitted, sessionReads: 1 },
        "complete private RSA": { encoded: unavailable, sessionReads: 0 },
        "private discriminator": { encoded: unavailable, sessionReads: 0 },
        "alternate private discriminator": { encoded: unavailable, sessionReads: 0 },
        "verify extractable": { encoded: admitted, sessionReads: 1 },
        "verify nonextractable": { encoded: admitted, sessionReads: 1 },
        "sign only": { encoded: unauthorized, sessionReads: 0 },
        "no operations": { encoded: unauthorized, sessionReads: 0 },
        "malformed operations": { encoded: unavailable, sessionReads: 0 },
        "nonstring operation": { encoded: unavailable, sessionReads: 0 },
        "duplicate operations": { encoded: unavailable, sessionReads: 0 },
        "malformed extractability": { encoded: unavailable, sessionReads: 0 },
      });
    }),
  );

  it.effect("refuses an unsupported critical header as unauthorized without fetching keys", () =>
    Effect.gen(function* () {
      const signer = yield* makeSigner;
      const served = { fetches: 0 };

      const certificates = Layer.succeed(AccessCertificates, {
        fetch: () => {
          served.fetches += 1;

          // oxlint-disable-next-line effecttsgo/global-json -- AccessCertificates.fetch is a fetch fake that must return a Promise<Response>, so the body is built synchronously
          return Promise.resolve(new Response(JSON.stringify({ keys: [signer.jwk] }), { status: 200 }));
        },
      });

      const verifier = yield* AccessAssertion.pipe(
        // oxlint-disable-next-line effecttsgo/strict-effect-provide -- this case is its own entry point with its own fake key endpoint.
        Effect.provide(AccessAssertion.layer.pipe(Layer.provide(certificates))),
      );

      const cookie = Redacted.make(validCookie);
      const control = yield* signOwner(signer);

      const critical = yield* signOwner(
        signer,
        { crit: ["pourover-test"], "pourover-test": true },
        { crit: { "pourover-test": true } },
      );

      const controlAnswer = yield* callIdentity(verifier, { accessAssertion: control, cookie });
      const fetchesAfterControl = served.fetches;
      const criticalAnswer = yield* callIdentity(verifier, { accessAssertion: critical, cookie });

      assert.deepStrictEqual(
        {
          control: [controlAnswer.encoded, fetchesAfterControl],
          critical: [criticalAnswer.encoded, served.fetches - fetchesAfterControl, criticalAnswer.lines],
        },
        {
          control: [admitted, 1],
          critical: [
            unauthorized,
            0,
            ['level=WARN message="Backoffice admission refused" operation=GetBackofficeIdentity reason=assertion'],
          ],
        },
      );
    }),
  );
});
