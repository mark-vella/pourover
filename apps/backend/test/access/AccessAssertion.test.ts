import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import {
  CompactSign,
  type JWTHeaderParameters,
  type JWTPayload,
  SignJWT,
  type SignOptions,
  exportJWK,
  generateKeyPair,
} from "jose";

import { assert, describe, it } from "@effect/vitest";

import {
  type AccessApplication,
  AccessAssertion,
  type AccessAssertionService,
  AccessCertificates,
} from "../../src/access/AccessAssertion.ts";

const application: AccessApplication = {
  issuer: "https://pourover-test.cloudflareaccess.com",
  audience: String.repeat(64)("a"),
};

type Signer = { readonly kid: string; readonly privateKey: CryptoKey; readonly jwk: object };

const makeSigner = Effect.fnUntraced(function* (kid: string) {
  const { publicKey, privateKey } = yield* Effect.promise(() => generateKeyPair("RS256", { extractable: true }));
  const jwk = yield* Effect.promise(() => exportJWK(publicKey));
  const signer: Signer = { kid, privateKey, jwk: { ...jwk, kid, alg: "RS256", use: "sig" } };

  return signer;
});

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

// The test clock starts at the epoch, so these times are seconds after it.
const ownerClaims: JWTPayload = {
  iss: application.issuer,
  aud: [application.audience],
  sub: "access-user-1",
  email: "Owner@Example.test",
  type: "app",
  iat: 0,
  nbf: 0,
  exp: 600,
};

const sign = (
  signer: Signer,
  claims: JWTPayload,
  header: Partial<JWTHeaderParameters> = {},
  options: SignOptions = {},
) =>
  Effect.promise(() =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: signer.kid, typ: "JWT", ...header })
      .sign(signer.privateKey, options)
      .then(Redacted.make),
  );

const signRaw = (signer: Signer, payload: string) =>
  Effect.promise(() =>
    new CompactSign(new TextEncoder().encode(payload))
      .setProtectedHeader({ alg: "RS256", kid: signer.kid, typ: "JWT" })
      .sign(signer.privateKey)
      .then(Redacted.make),
  );

type Answer = () => Response;

type KeyEndpoint = { response: Answer; fetches: number; urls: globalThis.Array<string> };

const json = (text: string) => () => new Response(text, { status: 200 });

const keySetOf = (...signers: ReadonlyArray<Signer>) =>
  encodeJson({ keys: Array.map(signers, ({ jwk }) => jwk) }).pipe(Effect.orDie, Effect.map(json));

const stalledBody = (served: { cancelled: number }) => () =>
  new Response(
    new ReadableStream({
      // oxlint-disable-next-line effecttsgo/new-promise -- ReadableStream's pull returns a Promise; this one never settles, so the body stalls.
      pull: () => new Promise<void>(() => {}),
      cancel: () => {
        served.cancelled += 1;
      },
    }),
    { status: 200 },
  );

const serving = (initial: Answer) => {
  const served: KeyEndpoint = { response: initial, fetches: 0, urls: [] };

  const layer = AccessAssertion.layer.pipe(
    Layer.provide(
      Layer.succeed(AccessCertificates, {
        fetch: ({ request }) => {
          served.fetches += 1;
          served.urls.push(`${request.method} ${request.url} ${request.redirect}`);

          return Promise.resolve(served.response());
        },
      }),
    ),
  );

  return { served, layer };
};

const verifyWith = (layer: Layer.Layer<AccessAssertion>, assertion: Redacted.Redacted) =>
  Effect.flatMap(AccessAssertion, ({ verify }) => verify({ application, assertion })).pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- each case is its own entry point with its own fake key endpoint.
    Effect.provide(layer),
    Effect.exit,
  );

const outcome = (
  exit: Exit.Exit<{ readonly email: string }, Effect.Error<ReturnType<AccessAssertionService["verify"]>>>,
) =>
  Exit.match(exit, {
    onSuccess: ({ email }) => `ok ${email}`,
    onFailure: (cause) => {
      const error = cause.reasons[0];

      return error?._tag === "Fail" ? `${error.error._tag} ${error.error.reason}` : "defect";
    },
  });

describe("AccessAssertion", () => {
  it.effect("accepts the owner's application token and fetches only the issuer's fixed key endpoint", () =>
    Effect.gen(function* () {
      const k1 = yield* makeSigner("k1");
      const keySet = yield* keySetOf(k1);
      const { served, layer } = serving(keySet);
      const token = yield* sign(k1, ownerClaims);
      const result = yield* verifyWith(layer, token);

      assert.deepStrictEqual(
        { result: outcome(result), urls: served.urls },
        {
          result: "ok owner@example.test",
          urls: ["GET https://pourover-test.cloudflareaccess.com/cdn-cgi/access/certs manual"],
        },
      );
    }),
  );

  it.effect("refuses each required claim when it is missing, and every other claim violation", () =>
    Effect.gen(function* () {
      const k1 = yield* makeSigner("k1");
      const other = yield* makeSigner("k1");
      const keySet = yield* keySetOf(k1);
      const { layer } = serving(keySet);

      const without = (claim: string): JWTPayload => ({ ...ownerClaims, [claim]: undefined });
      const stringIat = yield* encodeJson({ ...ownerClaims, iat: "0" }).pipe(Effect.orDie);

      const cases: ReadonlyArray<readonly [string, Effect.Effect<Redacted.Redacted>]> = [
        ...Array.map(
          ["iss", "aud", "sub", "email", "type", "iat", "nbf", "exp"],
          (claim) => [`missing ${claim}`, sign(k1, without(claim))] as const,
        ),
        ["wrong issuer", sign(k1, { ...ownerClaims, iss: "https://other.cloudflareaccess.com" })],
        ["wrong audience", sign(k1, { ...ownerClaims, aud: [String.repeat(64)("b")] })],
        ["expired", sign(k1, { ...ownerClaims, iat: -700, nbf: -700, exp: -100 })],
        ["future nbf", sign(k1, { ...ownerClaims, nbf: 60 })],
        ["future iat", sign(k1, { ...ownerClaims, iat: 60 })],
        ["string iat", signRaw(k1, stringIat)],
        ["empty subject", sign(k1, { ...ownerClaims, sub: "" })],
        ["service token", sign(k1, { ...ownerClaims, sub: "", email: undefined, common_name: "svc" })],
        ["organization token", sign(k1, { ...ownerClaims, type: "org" })],
        ["invalid email", sign(k1, { ...ownerClaims, email: "not an email" })],
        ["other key, same kid", sign(other, ownerClaims)],
        ["unknown kid", sign({ ...k1, kid: "k9" }, ownerClaims)],
        ["x5u header", sign(k1, ownerClaims, { x5u: "https://attacker.example/cert" })],
        ["jku header", sign(k1, ownerClaims, { jku: "https://attacker.example/keys" })],
        ["jwk header", sign(k1, ownerClaims, { jwk: { kty: "RSA", n: "AA", e: "AQAB" } })],
        ["x5c header", sign(k1, ownerClaims, { x5c: ["AA"] })],
        ["unknown header member", sign(k1, ownerClaims, { "pourover-test": "1" })],
        ["padded email", sign(k1, { ...ownerClaims, email: " Owner@Example.TEST " })],
      ];

      const results = yield* Effect.forEach(
        cases,
        ([name, token]) =>
          Effect.flatMap(token, (assertion) => verifyWith(layer, assertion)).pipe(
            Effect.map((exit) => [name, outcome(exit)] as const),
          ),
        { concurrency: 1 },
      );

      assert.deepStrictEqual(Record.fromEntries(results), {
        "missing iss": "AccessAssertionInvalid claims",
        "missing aud": "AccessAssertionInvalid claims",
        "missing sub": "AccessAssertionInvalid claims",
        "missing email": "AccessAssertionInvalid claims",
        "missing type": "AccessAssertionInvalid claims",
        "missing iat": "AccessAssertionInvalid claims",
        "missing nbf": "AccessAssertionInvalid claims",
        "missing exp": "AccessAssertionInvalid claims",
        "wrong issuer": "AccessAssertionInvalid claims",
        "wrong audience": "AccessAssertionInvalid claims",
        expired: "AccessAssertionInvalid claims",
        "future nbf": "AccessAssertionInvalid claims",
        "future iat": "AccessAssertionInvalid claims",
        "string iat": "AccessAssertionInvalid claims",
        "empty subject": "AccessAssertionInvalid claims",
        "service token": "AccessAssertionInvalid claims",
        "organization token": "AccessAssertionInvalid claims",
        "invalid email": "AccessAssertionInvalid claims",
        "other key, same kid": "AccessAssertionInvalid signature",
        "unknown kid": "AccessAssertionInvalid no-matching-key",
        "x5u header": "AccessAssertionInvalid header",
        "jku header": "AccessAssertionInvalid header",
        "jwk header": "AccessAssertionInvalid header",
        "x5c header": "AccessAssertionInvalid header",
        "unknown header member": "ok owner@example.test",
        "padded email": "ok owner@example.test",
      });
    }),
  );

  it.effect("refuses malformed, joined, unsigned and oversized assertions before fetching any key", () =>
    Effect.gen(function* () {
      const k1 = yield* makeSigner("k1");
      const keySet = yield* keySetOf(k1);
      const { served, layer } = serving(keySet);
      const signed = yield* sign(k1, ownerClaims);
      const token = Redacted.value(signed);
      const [header, payload] = String.split(token, ".");
      const hs256Header = yield* encodeJson({ alg: "HS256", kid: "k1" }).pipe(Effect.orDie);
      const noneHeader = yield* encodeJson({ alg: "none", kid: "k1" }).pipe(Effect.orDie);
      const hs256 = `${Buffer.from(hs256Header).toString("base64url")}.${payload}.x`;
      const none = `${Buffer.from(noneHeader).toString("base64url")}.${payload}.`;

      const cases = {
        empty: "",
        joined: `${token},${token}`,
        spaced: ` ${token}`,
        "two parts": `${header}.${payload}`,
        hs256,
        none,
        oversized: `${token}${String.repeat(16 * 1024)("A")}`,
      };

      const results = yield* Effect.forEach(
        Record.toEntries(cases),
        ([name, assertion]) =>
          verifyWith(layer, Redacted.make(assertion)).pipe(Effect.map((exit) => [name, outcome(exit)] as const)),
        { concurrency: 1 },
      );

      assert.deepStrictEqual(
        { results: Record.fromEntries(results), fetches: served.fetches },
        {
          results: {
            empty: "AccessAssertionInvalid malformed",
            joined: "AccessAssertionInvalid malformed",
            spaced: "AccessAssertionInvalid malformed",
            "two parts": "AccessAssertionInvalid malformed",
            hs256: "AccessAssertionInvalid header",
            none: "AccessAssertionInvalid malformed",
            oversized: "AccessAssertionInvalid oversized",
          },
          fetches: 0,
        },
      );
    }),
  );

  it.effect("uses the key set fetched for each call: K1, then K1 and K2, then K2 alone", () =>
    Effect.gen(function* () {
      const k1 = yield* makeSigner("k1");
      const k2 = yield* makeSigner("k2");
      const keySet = yield* keySetOf(k1);
      const { served, layer } = serving(keySet);
      const byK1 = yield* sign(k1, ownerClaims);
      const byK2 = yield* sign(k2, ownerClaims);

      const bothTokens = Effect.forEach([byK1, byK2], (token) => Effect.map(verifyWith(layer, token), outcome), {
        concurrency: 1,
      });

      const k1Only = yield* bothTokens;
      served.response = yield* keySetOf(k1, k2);
      const both = yield* bothTokens;
      served.response = yield* keySetOf(k2);
      const k2Only = yield* bothTokens;

      assert.deepStrictEqual(
        { k1Only, both, k2Only, fetches: served.fetches },
        {
          k1Only: ["ok owner@example.test", "AccessAssertionInvalid no-matching-key"],
          both: ["ok owner@example.test", "ok owner@example.test"],
          k2Only: ["AccessAssertionInvalid no-matching-key", "ok owner@example.test"],
          fetches: 6,
        },
      );
    }),
  );

  it.effect("reports a broken key endpoint as unavailable, never as an invalid token", () =>
    Effect.gen(function* () {
      const k1 = yield* makeSigner("k1");
      const token = yield* sign(k1, ownerClaims);
      const notAKeySet = yield* encodeJson({ keys: "none" }).pipe(Effect.orDie);

      const unusableKey = yield* encodeJson({
        keys: [{ kty: "RSA", kid: "k1", alg: "RS256", n: "AA", e: "AQAB" }],
      }).pipe(Effect.orDie);

      const twoMatchingKeys = yield* encodeJson({ keys: [k1.jwk, k1.jwk] }).pipe(Effect.orDie);

      const responses = {
        "5xx": () => new Response("down", { status: 503 }),
        redirect: () => new Response(null, { status: 302, headers: [["location", "https://attacker.example/"]] }),
        "malformed json": () => new Response("{", { status: 200 }),
        "not a key set": json(notAKeySet),
        "unusable key": json(unusableKey),
        "two matching keys": json(twoMatchingKeys),
        oversized: () => new Response(String.repeat(64 * 1024 + 1)(" "), { status: 200 }),
        rejected: () => {
          throw new TypeError("network");
        },
      } satisfies Record.ReadonlyRecord<string, Answer>;

      const results = yield* Effect.forEach(
        Record.toEntries(responses),
        ([name, response]) =>
          verifyWith(serving(response).layer, token).pipe(Effect.map((exit) => [name, outcome(exit)] as const)),
        { concurrency: 1 },
      );

      assert.deepStrictEqual(Record.fromEntries(results), {
        "5xx": "AccessKeysUnavailable status",
        redirect: "AccessKeysUnavailable redirect",
        "malformed json": "AccessKeysUnavailable key-set",
        "not a key set": "AccessKeysUnavailable key-set",
        "unusable key": "AccessKeysUnavailable key-set",
        "two matching keys": "AccessKeysUnavailable key-set",
        oversized: "AccessKeysUnavailable oversized",
        rejected: "AccessKeysUnavailable fetch",
      });
    }),
  );

  it.effect("preserves key-source metadata and public-key-only verification", () =>
    Effect.gen(function* () {
      const signer = yield* makeSigner("k1");
      const token = yield* sign(signer, ownerClaims);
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
            const keySet = yield* encodeJson({ keys: [{ ...signer.jwk, ...restrictions }] }).pipe(Effect.orDie);
            const exit = yield* verifyWith(serving(json(keySet)).layer, token);

            return [name, outcome(exit)] as const;
          }),
        { concurrency: 1 },
      );

      assert.deepStrictEqual(Record.fromEntries(results), {
        unrestricted: "ok owner@example.test",
        "unrelated metadata": "ok owner@example.test",
        "complete private RSA": "AccessKeysUnavailable key-set",
        "private discriminator": "AccessKeysUnavailable key-set",
        "alternate private discriminator": "AccessKeysUnavailable key-set",
        "verify extractable": "ok owner@example.test",
        "verify nonextractable": "ok owner@example.test",
        "sign only": "AccessAssertionInvalid no-matching-key",
        "no operations": "AccessAssertionInvalid no-matching-key",
        "malformed operations": "AccessKeysUnavailable key-set",
        "nonstring operation": "AccessKeysUnavailable key-set",
        "duplicate operations": "AccessKeysUnavailable key-set",
        "malformed extractability": "AccessKeysUnavailable key-set",
      });
    }),
  );

  it.effect("refuses an unsupported critical header as invalid before fetching any key", () =>
    Effect.gen(function* () {
      const k1 = yield* makeSigner("k1");
      const keySet = yield* keySetOf(k1);
      const { served, layer } = serving(keySet);
      const control = yield* sign(k1, ownerClaims, { "pourover-test": true });

      const critical = yield* sign(
        k1,
        ownerClaims,
        { crit: ["pourover-test"], "pourover-test": true },
        { crit: { "pourover-test": true } },
      );

      const controlResult = yield* verifyWith(layer, control);
      const fetchesAfterControl = served.fetches;
      const criticalResult = yield* verifyWith(layer, critical);

      assert.deepStrictEqual(
        {
          control: outcome(controlResult),
          critical: outcome(criticalResult),
          criticalFetches: served.fetches - fetchesAfterControl,
        },
        { control: "ok owner@example.test", critical: "AccessAssertionInvalid header", criticalFetches: 0 },
      );
    }),
  );

  it.effect("reports key bytes that end inside a UTF-8 sequence as an unreadable body", () =>
    Effect.gen(function* () {
      const k1 = yield* makeSigner("k1");
      const token = yield* sign(k1, ownerClaims);
      const encoder = new TextEncoder();
      const keySet = yield* encodeJson({ note: "€", keys: [k1.jwk] }).pipe(Effect.orDie);
      const keys = encoder.encode(keySet);
      const euro = keys.indexOf(0xe2);

      const chunked =
        (...chunks: ReadonlyArray<Uint8Array>) =>
        () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start: (controller) => {
                Array.forEach(chunks, (chunk) => controller.enqueue(chunk));
                controller.close();
              },
            }),
            { status: 200 },
          );

      const responses = {
        whole: chunked(keys),
        "split inside a character": chunked(keys.subarray(0, euro + 1), keys.subarray(euro + 1)),
        "ends inside a character": chunked(keys, encoder.encode("€").subarray(0, 1)),
        "ends inside a character, split": chunked(
          keys,
          encoder.encode("€").subarray(0, 1),
          encoder.encode("€").subarray(1, 2),
        ),
      } satisfies Record.ReadonlyRecord<string, Answer>;

      const results = yield* Effect.forEach(
        Record.toEntries(responses),
        ([name, response]) =>
          verifyWith(serving(response).layer, token).pipe(Effect.map((exit) => [name, outcome(exit)] as const)),
        { concurrency: 1 },
      );

      assert.deepStrictEqual(Record.fromEntries(results), {
        whole: "ok owner@example.test",
        "split inside a character": "ok owner@example.test",
        "ends inside a character": "AccessKeysUnavailable body",
        "ends inside a character, split": "AccessKeysUnavailable body",
      });
    }),
  );

  it.effect("ends a stalled key body at the deadline and cancels its stream", () =>
    Effect.gen(function* () {
      const k1 = yield* makeSigner("k1");
      const token = yield* sign(k1, ownerClaims);
      const counter = { cancelled: 0 };
      const { layer } = serving(stalledBody(counter));
      const fiber = yield* Effect.forkChild(verifyWith(layer, token));

      yield* TestClock.adjust("3 seconds");

      const result = yield* Fiber.join(fiber);

      assert.deepStrictEqual(
        { result: outcome(result), cancelled: counter.cancelled },
        { result: "AccessKeysUnavailable timeout", cancelled: 1 },
      );
    }),
  );

  it.live(
    "keeps the deadline when cancelling the key body never settles or rejects",
    () =>
      Effect.gen(function* () {
        const k1 = yield* makeSigner("k1");
        const token = yield* sign(k1, ownerClaims);
        const cancels = { never: 0, rejects: 0 };

        const stalled = (status: number, cancel: () => Promise<void>) => () =>
          new Response(
            // oxlint-disable-next-line effecttsgo/new-promise -- ReadableStream's pull returns a Promise; this one never settles, so the body stalls.
            new ReadableStream({ pull: () => new Promise<void>(() => {}), cancel }),
            { status },
          );

        const settled = (answer: Answer) =>
          verifyWith(serving(answer).layer, token).pipe(
            Effect.map(outcome),
            Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.succeed("still running after 5 s") }),
          );

        const results = yield* Effect.all(
          {
            neverSettles: settled(
              stalled(200, () => {
                cancels.never += 1;

                // oxlint-disable-next-line effecttsgo/new-promise -- ReadableStream's cancel returns a Promise; this one never settles, to test the deadline.
                return new Promise<void>(() => {});
              }),
            ),
            rejects: settled(
              stalled(200, () => {
                cancels.rejects += 1;

                return Promise.reject(new Error("cancel failed"));
              }),
            ),
            refusedStatus: settled(
              // oxlint-disable-next-line effecttsgo/new-promise -- ReadableStream's cancel returns a Promise; this one never settles, to test the deadline.
              stalled(503, () => new Promise<void>(() => {})),
            ),
          },
          { concurrency: "unbounded" },
        );

        assert.deepStrictEqual(
          { results, cancels },
          {
            results: {
              neverSettles: "AccessKeysUnavailable timeout",
              rejects: "AccessKeysUnavailable timeout",
              refusedStatus: "AccessKeysUnavailable status",
            },
            cancels: { never: 1, rejects: 1 },
          },
        );
      }),
    { timeout: 15_000 },
  );

  it.effect("aborts the signal it hands the key fetch when the caller is interrupted or the deadline passes", () =>
    Effect.gen(function* () {
      const k1 = yield* makeSigner("k1");
      const token = yield* sign(k1, ownerClaims);
      const signals: globalThis.Array<AbortSignal> = [];

      const layer = AccessAssertion.layer.pipe(
        Layer.provide(
          Layer.succeed(AccessCertificates, {
            fetch: ({ signal }) => {
              signals.push(signal);

              // oxlint-disable-next-line effecttsgo/new-promise -- AccessCertificates.fetch returns a Promise<Response>; this one never settles, so only the signal ends the call.
              return new Promise<Response>(() => {});
            },
          }),
        ),
      );

      const interrupted = yield* Effect.forkChild(verifyWith(layer, token));

      yield* Effect.yieldNow;
      yield* Fiber.interrupt(interrupted);

      const timedOut = yield* Effect.forkChild(verifyWith(layer, token));

      yield* Effect.yieldNow;
      const beforeDeadline = Array.map(signals, (signal) => signal.aborted);
      yield* TestClock.adjust("3 seconds");
      const result = yield* Fiber.join(timedOut);

      assert.deepStrictEqual(
        { beforeDeadline, result: outcome(result), afterDeadline: Array.map(signals, (signal) => signal.aborted) },
        { beforeDeadline: [true, false], result: "AccessKeysUnavailable timeout", afterDeadline: [true, true] },
      );
    }),
  );
});
