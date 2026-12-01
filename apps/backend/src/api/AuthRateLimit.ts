import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Headers from "effect/http/Headers";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as IpNetwork from "effect/net/IpNetwork";
import * as NetAddress from "effect/net/NetAddress";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";

import { logRedactedCause } from "@pourover/auth/AuthLogger";

/**
 * The gateway's two Workers Rate Limiting bindings, one per budget: a client's (`ClientKeys.client`) and an IPv6 /48's
 * (`ClientKeys.network`). `apps/infra/src/AuthRateLimit.ts` decides whether they are bound, and at what limits.
 */
export const AUTH_RATE_LIMIT = "AUTH_RATE_LIMIT";

export const AUTH_NETWORK_RATE_LIMIT = "AUTH_NETWORK_RATE_LIMIT";

/** Cloudflare's runtime binding, as Alchemy types it. */
type RateLimitBinding = Effect.Success<Cloudflare.RateLimitClient["raw"]>;

type WorkerEnvironment = (typeof Cloudflare.Workers.WorkerEnvironment)["Service"];

/**
 * The binding named `binding` rejected its `limit`. Its cause is logged redacted, because nothing says it cannot carry
 * the key; the name is not personal data.
 */
class RateLimitRejected extends Schema.TaggedError<RateLimitRejected, { readonly brand: unique symbol }>()(
  "RateLimitRejected",
  { binding: Schema.String, cause: Schema.Defect() },
) {}

export type AuthRateLimitService = {
  /** `None` admits the request; `Some` is the answer the gateway gives instead of forwarding it. */
  readonly refusal: (input: {
    readonly request: HttpServerRequest.HttpServerRequest;
  }) => Effect.Effect<
    Option.Option<HttpServerResponse.HttpServerResponse>,
    never,
    Cloudflare.Workers.WorkerEnvironment
  >;
};

/**
 * Writes only. The public reads (`PublicAuthRoutes.ts`) are `get-session`, which every page load sends, and the two
 * link verifications, whose tokens are random; none sends mail or checks a password.
 */
const isCounted = ({ method }: HttpServerRequest.HttpServerRequest) =>
  method !== "GET" && method !== "HEAD" && method !== "OPTIONS";

/** Why a request has no client key of its own. */
export type UnusableClientAddress = "absent" | "unparseable";

/** The budgets one counted request spends from. */
export type ClientKeys = {
  /**
   * An IPv4 address, an IPv6 /64, the prefix of one network link, or the IPv4 address a 6to4 or Teredo address carries,
   * under that form's own prefix.
   */
  readonly client: string;
  /**
   * An IPv6 address's /48, the prefix a site may be given whole, so a caller who holds one gets a budget per /64 only
   * up to the /48's own. An IPv4 client has none.
   */
  readonly network: Option.Option<string>;
};

/** A client key with no /48, for an IPv4 address alone or, after `prefix`, for one an IPv6 address carries. */
const ipv4Keys = (address: NetAddress.Ipv4Address, prefix = ""): ClientKeys => ({
  client: `${prefix}${NetAddress.formatIp(address)}`,
  network: Option.none(),
});

const ipv4Of = (high: number, low: number) =>
  Result.getSuccess(NetAddress.ipv4FromOctets([high >>> 8, high & 0xff, low >>> 8, low & 0xff]));

/**
 * Keys a 6to4 or Teredo address by the IPv4 address it carries, which the caller must hold to get an answer. A 6to4
 * site is `2002:V4ADDR::/48` (RFC 3056 section 2), so by prefix one IPv4 address would buy one more /48. Teredo is
 * `2001:0:<server>:<flags>:<port>:<client>`, the client's address with every bit inverted (RFC 4380 section 4). A relay
 * checks the client field against the packet's source, but sends to a cone client without asking its server (sections
 * 5.4.1 and 5.4.2), so by prefix a caller would get a /64 and a /48 for each server field it writes. Each form keeps
 * its own prefix, `6to4:` or `teredo:`, so a relay on the return route that writes another client's IPv4 address
 * spends that form's budget, never the native IPv4 client's: one IPv4 address holds at most three client budgets.
 */
const embeddedIpv4Keys = (address: NetAddress.Ipv6Address): Option.Option<ClientKeys> => {
  const [first, second, third, , , , seventh, eighth] = NetAddress.ipv6ToSegments(address);

  if (first === 0x2002) {
    return Option.map(ipv4Of(second, third), (ipv4) => ipv4Keys(ipv4, "6to4:"));
  }

  return first === 0x2001 && second === 0
    ? Option.map(ipv4Of(seventh ^ 0xffff, eighth ^ 0xffff), (ipv4) => ipv4Keys(ipv4, "teredo:"))
    : Option.none();
};

const prefixOf = (address: NetAddress.Ipv6Address, length: 48 | 64) =>
  Result.map(IpNetwork.fromAddress(address, length), IpNetwork.format);

/** An IPv4-mapped IPv6 address is its IPv4 address; 6to4 and Teredo addresses are keyed by `embeddedIpv4Keys`. */
const keysOf = (address: NetAddress.IpAddress): Result.Result<ClientKeys, NetAddress.NetAddressError> => {
  const canonical = NetAddress.toCanonical(address);

  if (NetAddress.isIpv4Address(canonical)) {
    return Result.succeed(ipv4Keys(canonical));
  }

  return Option.match(embeddedIpv4Keys(canonical), {
    onSome: Result.succeed,
    onNone: () =>
      Result.all({ client: prefixOf(canonical, 64), network: Result.map(prefixOf(canonical, 48), Option.some) }),
  });
};

/** The rate-limit keys for a `CF-Connecting-IP` value, or why there are none. Anything from a `%` on is dropped. */
export const clientKeys = (address: Option.Option<string>): Result.Result<ClientKeys, UnusableClientAddress> =>
  Option.match(Option.filter(address, String.isNonEmpty), {
    onNone: () => Result.fail("absent"),
    onSome: (value) =>
      Function.pipe(
        NetAddress.ipFromString(Array.headNonEmpty(String.split(value, "%"))),
        Result.flatMap(keysOf),
        Result.mapError((): UnusableClientAddress => "unparseable"),
      ),
  });

/**
 * Every request without a usable address shares this one client key and no network key, so a missing or malformed
 * header limits more, never less: varying it buys a caller nothing.
 */
const sharedKeys: ClientKeys = { client: "unknown", network: Option.none() };

/** 60 seconds is the longest period Cloudflare offers, so it covers the window whichever period the stage binds. */
const tooManyRequests = HttpServerResponse.jsonUnsafe(
  { code: "TOO_MANY_REQUESTS" },
  { status: 429, headers: { "retry-after": "60" } },
);

const keysFor = (request: HttpServerRequest.HttpServerRequest) =>
  Result.match(clientKeys(Headers.get(request.headers, "cf-connecting-ip")), {
    onSuccess: Effect.succeed,
    // From the internet the header names the client, and the www-app Worker hands the request on unchanged. From a
    // Worker on another zone it names one Cloudflare address, and from a Worker on the gateway's zone it is the
    // `x-real-ip` that Worker set (Cloudflare's "Cloudflare HTTP headers" page). This line shows at once if a deploy
    // finds no usable value. It never carries the value.
    onFailure: (reason) =>
      Effect.logWarning("Auth rate limit key unusable").pipe(Effect.annotateLogs({ reason }), Effect.as(sharedKeys)),
  });

const bindingAt = (env: WorkerEnvironment, name: string) =>
  // oxlint-disable-next-line typescript/no-unsafe-argument -- WorkerEnvironment is Alchemy's `Record<string, any>`; the gateway binds a rate limiter under this name, or nothing.
  Option.fromNullishOr<RateLimitBinding>(env[name]);

/** Spends one from `key`'s budget in the binding called `name`. No binding, or no key, admits. */
const spend = Effect.fnUntraced(function* ({
  name,
  binding,
  key,
}: {
  readonly name: string;
  readonly binding: Option.Option<RateLimitBinding>;
  readonly key: Option.Option<string>;
}) {
  if (Option.isNone(binding) || Option.isNone(key)) {
    return true;
  }

  const { success } = yield* Effect.tryPromise({
    try: () => binding.value.limit({ key: key.value }),
    catch: (cause) => RateLimitRejected.make({ binding: name, cause }),
  });

  return success;
});

export class AuthRateLimit extends Context.Service<AuthRateLimit, AuthRateLimitService>()(
  "@pourover/backend/api/AuthRateLimit",
  {
    make: Effect.gen(function* () {
      const refusal = Effect.fn("Gateway.authRateLimit")(
        function* ({ request }: { readonly request: HttpServerRequest.HttpServerRequest }) {
          if (!isCounted(request)) {
            return Option.none();
          }

          const env = yield* Cloudflare.Workers.WorkerEnvironment;
          const clientLimit = bindingAt(env, AUTH_RATE_LIMIT);
          const networkLimit = bindingAt(env, AUTH_NETWORK_RATE_LIMIT);

          // Unbound only in a test stack: `authRateLimits` binds both on every deployed stage.
          if (Option.isNone(clientLimit) && Option.isNone(networkLimit)) {
            return Option.none();
          }

          const keys = yield* keysFor(request);

          // The client's budget first, so a client already refused spends nothing of its network's.
          const client = yield* spend({ name: AUTH_RATE_LIMIT, binding: clientLimit, key: Option.some(keys.client) });

          if (!client) {
            return Option.some(tooManyRequests);
          }

          const network = yield* spend({ name: AUTH_NETWORK_RATE_LIMIT, binding: networkLimit, key: keys.network });

          return network ? Option.none() : Option.some(tooManyRequests);
        },
        Effect.tapError(({ binding, cause }) =>
          logRedactedCause("Auth rate limit failed", cause).pipe(Effect.annotateLogs({ binding })),
        ),
        // A limiter that cannot answer refuses: it guards password checks and mail.
        Effect.orElseSucceed(() => Option.some(HttpServerResponse.empty({ status: 503 }))),
      );

      return { refusal };
    }),
  },
) {
  static readonly layer = Layer.effect(this, this.make);
}
