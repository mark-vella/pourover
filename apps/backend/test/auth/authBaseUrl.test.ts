import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { expect, it } from "@effect/vitest";

import { makeAuthOptions } from "@pourover/auth/AuthOptions";

import { authBaseUrl } from "../../src/auth/authBaseUrl.ts";

const app = "https://app.example.com";

const api = "https://api.example.com";

const backoffice = "https://backoffice.example.com";

const makeAuth = (backofficeUrl: Option.Option<URL> = Option.none()) => {
  const links: globalThis.Array<string> = [];

  const options = makeAuthOptions({
    mail: {
      // oxlint-disable-next-line effecttsgo/async-function -- Better Auth's mail hook returns a Promise; this one sends nothing
      sendMagicLink: async () => {},
      // oxlint-disable-next-line effecttsgo/async-function -- Better Auth's mail hook returns a Promise; this one records the link
      sendVerificationEmail: async ({ url }) => {
        links.push(url);
      },
      // oxlint-disable-next-line effecttsgo/async-function -- Better Auth's mail hook returns a Promise; this one sends nothing
      sendPasswordReset: async () => {},
    },
    logger: { disabled: true },
  });

  const auth = betterAuth({
    ...options,
    baseURL: authBaseUrl({ app: new URL(app), api: new URL(api), backoffice: backofficeUrl }),
    secret: "kP3vX9qL2mR8sW4yH7bN6jC1fG5dA0eUtZ",
    database: memoryAdapter({ user: [], account: [], session: [], verification: [] }),
    advanced: { ...options.advanced, disableOriginCheck: false },
  });

  return { auth, links };
};

type Auth = ReturnType<typeof makeAuth>["auth"];

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const signUp = Effect.fnUntraced(function* (auth: Auth, origin: string, email: string) {
  const body = yield* encodeJson({ name: "Ada", email, password: "correct-horse-battery-staple" }).pipe(Effect.orDie);

  return yield* Effect.promise(() =>
    auth.handler(
      new Request(`${origin}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body,
      }),
    ),
  );
});

const linkView = (link: string | undefined) => {
  const url = new URL(link ?? "about:blank");

  return `${url.origin}${url.pathname}`;
};

it.effect("builds each verification link on the host its sign-up came through", () =>
  Effect.gen(function* () {
    const { auth, links } = makeAuth();

    const throughApp = yield* signUp(auth, app, "ada@example.com");
    const throughGateway = yield* signUp(auth, api, "grace@example.com");

    expect({ statuses: [throughApp.status, throughGateway.status], links: Array.map(links, linkView) }).toStrictEqual({
      statuses: [200, 200],
      links: [`${app}/api/auth/verify-email`, `${api}/api/auth/verify-email`],
    });
  }),
);

it.effect("refuses a sign-up from an origin outside both hosts", () =>
  Effect.gen(function* () {
    const { auth, links } = makeAuth();

    const response = yield* signUp(auth, "https://evil.example.com", "mallory@example.com");

    expect({ status: response.status, links }).toStrictEqual({ status: 403, links: [] });
  }),
);

it.effect("serves the backoffice host only once its generated URL is configured", () =>
  Effect.gen(function* () {
    const unconfigured = makeAuth();
    const configured = makeAuth(Option.some(new URL(backoffice)));

    const refused = yield* signUp(unconfigured.auth, backoffice, "ada@example.com");
    const accepted = yield* signUp(configured.auth, backoffice, "ada@example.com");
    const appStill = yield* signUp(configured.auth, app, "grace@example.com");

    expect({
      statuses: [refused.status, accepted.status, appStill.status],
      unconfiguredLinks: unconfigured.links,
      links: Array.map(configured.links, linkView),
    }).toStrictEqual({
      statuses: [403, 200, 200],
      unconfiguredLinks: [],
      links: [`${backoffice}/api/auth/verify-email`, `${app}/api/auth/verify-email`],
    });
  }),
);

it.effect("sets the __Secure- session cookie on verification, and finds the session from the cookie alone", () =>
  Effect.gen(function* () {
    const { auth, links } = makeAuth();

    yield* signUp(auth, app, "ada@example.com");

    const verified = yield* Effect.promise(() => auth.handler(new Request(links[0] ?? "about:blank")));

    const cookie = Function.pipe(
      verified.headers.getSetCookie(),
      Array.map((setCookie) => String.split(setCookie, ";")[0]),
      Array.join("; "),
    );

    const session = yield* Effect.promise(() =>
      auth.api.getSession({
        headers: new Headers([["cookie", cookie]]),
        query: { disableCookieCache: true, disableRefresh: true },
      }),
    );

    expect({
      status: verified.status,
      sessionCookie: String.startsWith("__Secure-better-auth.session_token=")(cookie),
      email: session?.user.email,
    }).toStrictEqual({ status: 302, sessionCookie: true, email: "ada@example.com" });
  }),
);
