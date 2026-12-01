import * as String from "effect/String";

type Fetcher = { readonly fetch: (request: Request) => Promise<Response> };

type Env = { readonly ASSETS: Fetcher; readonly GATEWAY: Fetcher };

const isApi = (pathname: string) => pathname === "/api" || String.startsWith("/api/")(pathname);

// @public -- Alchemy builds this module as the Website Worker entry (`main` in binding.ts).
export default {
  fetch: (request: Request, env: Env) =>
    isApi(new URL(request.url).pathname) ? env.GATEWAY.fetch(request) : env.ASSETS.fetch(request),
};
