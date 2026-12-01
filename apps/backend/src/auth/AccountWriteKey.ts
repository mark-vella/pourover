import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

import { AccountWriteKey } from "@pourover/auth/AuthRpcs";

/** The secret binding that `composeAuth` gives the auth and Onboarding Workers, never the gateway. */
export const ACCOUNT_WRITE_KEY = "ACCOUNT_WRITE_KEY";

/**
 * The account write key, read once in a Worker's init. At plan, Alchemy would bind any Config the init reads
 * from the deploying shell, so the read waits for the runtime, where `composeAuth`'s binding supplies it.
 * `None` means the Worker has no usable key, and every account write fails closed. The read decodes through the
 * wire contract's schema, so an empty key is unusable here rather than failing to encode on the call. An invalid
 * key does not fail init, which would also take down sign-in on the auth Worker and every onboarding read.
 */
export const readAccountWriteKey = Effect.gen(function* () {
  const alchemyPhase = yield* Alchemy.ALCHEMY_PHASE;

  if (alchemyPhase === "plan") {
    return Option.none<Redacted.Redacted>();
  }

  return yield* Config.option(Config.schema(AccountWriteKey, ACCOUNT_WRITE_KEY)).pipe(
    Effect.catchTag("ConfigError", () =>
      Effect.logWarning("Account write key invalid").pipe(Effect.as(Option.none<Redacted.Redacted>())),
    ),
  );
});

const sha256 = (key: Redacted.Redacted) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(Redacted.value(key))));

/**
 * Compares two keys in constant time. Hashing both first fixes the length, so the comparison never stops early
 * and its timing depends on neither key's length nor its content (Cloudflare's workers-best-practices,
 * runtime-patterns.md "Use Web Crypto for secure token generation"). The digests are folded byte by byte
 * instead of with workerd's `crypto.subtle.timingSafeEqual`, which Node lacks, so tests run the same code.
 */
export const accountWriteKeysMatch = Effect.fnUntraced(function* (
  expected: Redacted.Redacted,
  presented: Redacted.Redacted,
) {
  const expectedDigest = yield* sha256(expected);
  const presentedDigest = yield* sha256(presented);
  const expectedBytes = new DataView(expectedDigest);
  const presentedBytes = new DataView(presentedDigest);

  const difference = Array.reduce(
    Array.makeBy(expectedBytes.byteLength, (index) => expectedBytes.getUint8(index) ^ presentedBytes.getUint8(index)),
    0,
    (folded, byte) => folded | byte,
  );

  return difference === 0;
});
