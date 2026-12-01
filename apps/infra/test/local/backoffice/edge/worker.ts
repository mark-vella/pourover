import { SignJWT, importJWK } from "jose";

type Fetcher = { readonly fetch: (request: Request) => Promise<Response> };

type Env = {
  readonly WEBSITE: Fetcher;
  readonly EDGE_SIGNING_JWK: string;
  readonly EDGE_KID: string;
  readonly EDGE_ISSUER: string;
  readonly EDGE_AUDIENCE: string;
  readonly EDGE_EMAIL: string;
};

let signedAs: string | undefined;

// oxlint-disable-next-line effecttsgo/async-function -- this plain Workers module runs no Effect runtime (lint forbids Effect.runPromise under test/), so its fetch handler awaits jose's Promise API
const assertionFor = async (env: Env, email: string) => {
  // oxlint-disable-next-line effecttsgo/global-json -- this plain Workers module runs no Effect runtime (lint forbids Effect.runPromise under test/), so its fetch handler parses the JWK text the stack encoded
  const key = await importJWK(JSON.parse(env.EDGE_SIGNING_JWK), "RS256");
  // oxlint-disable-next-line effecttsgo/global-date -- this plain Workers module runs no Effect runtime (lint forbids Effect.runPromise under test/), so its fetch handler reads the wall clock for the assertion's iat, nbf and exp
  const now = Math.floor(Date.now() / 1000);

  return new SignJWT({
    iss: env.EDGE_ISSUER,
    aud: [env.EDGE_AUDIENCE],
    sub: `access-${email}`,
    email,
    type: "app",
    iat: now - 5,
    nbf: now - 5,
    exp: now + 600,
  })
    .setProtectedHeader({ alg: "RS256", kid: env.EDGE_KID, typ: "JWT" })
    .sign(key);
};

type EdgeHandler = { readonly fetch: (request: Request, env: Env) => Promise<Response> };

const handler: EdgeHandler = {
  // oxlint-disable-next-line effecttsgo/async-function -- the Workers module fetch handler returns a Promise<Response>; this plain Workers module runs no Effect runtime (lint forbids Effect.runPromise under test/), so its fetch handler cannot be Effect
  fetch: async (request, env) => {
    const url = new URL(request.url);

    if (url.pathname === "/__edge/as") {
      signedAs = url.searchParams.get("email") ?? undefined;

      return new Response(signedAs ?? env.EDGE_EMAIL);
    }

    const headers = new Headers(request.headers);

    headers.set("cf-access-jwt-assertion", await assertionFor(env, signedAs ?? env.EDGE_EMAIL));

    return env.WEBSITE.fetch(new Request(request, { headers }));
  },
};

// @public -- Alchemy builds this module as the edge fixture's Worker entry.
export default handler;
