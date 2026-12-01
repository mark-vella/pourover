import type { BetterAuthOptions } from "better-auth";
import * as Option from "effect/Option";

export type AuthOrigins = {
  readonly app: URL;
  readonly api: URL;
  readonly backoffice: Option.Option<URL>;
};

/**
 * Better Auth builds links, callbacks and trusted origins on whichever of these hosts a request came through. The
 * `fallback` serves direct `auth.api` calls whose headers carry no host, such as the actor lookup's `getSession`; without
 * it they fail (`better-auth@1.7.10` `dist/api/to-auth-endpoints.mjs:15-20`). A fixed `protocol` keeps the `__Secure-`
 * cookie prefix, which a dynamic config otherwise takes from `NODE_ENV` (`dist/cookies/index.mjs:20-23`).
 */
export const authBaseUrl = ({ app, api, backoffice }: AuthOrigins) =>
  ({
    allowedHosts: [app.host, api.host, ...Option.toArray(Option.map(backoffice, ({ host }) => host))],
    fallback: app.origin,
    protocol: app.protocol === "http:" ? "http" : "https",
  }) satisfies BetterAuthOptions["baseURL"];
