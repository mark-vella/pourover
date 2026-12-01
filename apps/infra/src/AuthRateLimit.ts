import * as Alchemy from "alchemy";
import { StackName } from "alchemy/Stack";
import * as Effect from "effect/Effect";
import * as Hash from "effect/Hash";
import * as Option from "effect/Option";

import * as Cloudflare from "@alchemy.run/cloudflare";

import type ApiWorker from "@pourover/backend";
import { AUTH_NETWORK_RATE_LIMIT, AUTH_RATE_LIMIT } from "@pourover/backend/api/AuthRateLimit";

/** Cloudflare's `simple` rate limit: `limit` requests per `period` seconds, counted per key in each location. */
type RateLimitProps = Cloudflare.RateLimitProps["simple"];

/** The gateway's two budgets: one client (an IPv4 address or an IPv6 /64), and one IPv6 /48. */
export type AuthRateLimits = { readonly client: RateLimitProps; readonly network: RateLimitProps };

/**
 * Every deployed stage: 10 auth writes a minute from one client, more than a person signing in needs, and 100 from one
 * IPv6 /48. A client that holds ten /64s of a /48 it shares with others can spend that /48's 100 a minute, and while it
 * keeps going every other client in the /48 is refused on sign-in, sign-up and magic-link requests. That is the price
 * of not letting a /48 holder walk around the per-/64 budget. An IPv4 address has no /48 and at most three client
 * budgets: its own, and its 6to4 and Teredo forms'.
 */
const deployedAuthRateLimits = {
  client: { limit: 10, period: 60 },
  network: { limit: 100, period: 60 },
} satisfies AuthRateLimits;

/**
 * What a test stack asks of the gateway's auth limiter: its own limits, or `"off"`. A stage's settings have no such
 * field (`StageSettings`), so a stage always runs `deployedAuthRateLimits`.
 */
export type TestStackAuthRateLimit = AuthRateLimits | "off";

/** The one decision whether the gateway limits auth writes, and how many. */
const authRateLimits = (testStack: TestStackAuthRateLimit | undefined): Option.Option<AuthRateLimits> => {
  if (testStack === undefined) {
    return Option.some(deployedAuthRateLimits);
  }

  return testStack === "off" ? Option.none() : Option.some(testStack);
};

type ApiWorkerResource = Effect.Success<typeof ApiWorker>;

/**
 * Counters are shared by every binding with the same namespace id in the account, so each stack, stage and binding
 * gets its own: a test stack's requests never spend a stage's budget. A positive integer, as Cloudflare requires.
 */
const namespaceIdOf = (stackName: string, stage: string, name: string) =>
  `${1 + (Math.abs(Hash.string(`${stackName}/${stage}/${name}`)) % 1_000_000_000)}`;

export const bindAuthRateLimit = Effect.fn("bindAuthRateLimit")(function* (
  api: ApiWorkerResource,
  testStack: TestStackAuthRateLimit | undefined,
) {
  const stackName = yield* StackName;
  const stage = yield* Alchemy.Stage;

  const bindLimit = (name: string, simple: RateLimitProps) =>
    api.bind`${name}`({
      bindings: [
        Cloudflare.RateLimit(name, { namespaceId: namespaceIdOf(stackName, stage, name), simple }).toWorkerBinding(),
      ],
    });

  yield* Option.match(authRateLimits(testStack), {
    onNone: () => Effect.void,
    onSome: ({ client, network }) =>
      Effect.andThen(bindLimit(AUTH_RATE_LIMIT, client), bindLimit(AUTH_NETWORK_RATE_LIMIT, network)),
  });
});
